import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { load as loadVectorExtension } from 'sqlite-vec';
import { AppError } from './store.js';
import { createBlobStore } from './blob-store.js';
import { documents } from './seed.js';
import { embedTexts, EMBEDDING_MODEL, EMBEDDING_SIZE, prepareEmbeddings } from './embedding.js';
import { parsePdf, splitPages } from './pdf.js';

const specificationPdf = new URL('../fixtures/daily-spec-v2.pdf', import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');

function terms(text) {
  const words = text.toLowerCase().match(/[a-z0-9]+|[\p{Script=Han}]+/gu) || [];
  return new Set(words.flatMap(word => {
    if (!/\p{Script=Han}/u.test(word) || word.length === 1) return [word];
    return Array.from({ length: word.length - 1 }, (_, index) => word.slice(index, index + 2));
  }));
}

function lexicalOverlap(query, text) {
  const document = terms(text);
  return [...query].filter(term => document.has(term)).length / Math.max(query.size, 1);
}

export function createRag(path = ':memory:', { blobs = createBlobStore() } = {}) {
  const db = new DatabaseSync(path, { allowExtension: true });
  loadVectorExtension(db);
  db.enableLoadExtension(false);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS knowledge_documents (
      id INTEGER PRIMARY KEY, scope TEXT NOT NULL, product TEXT NOT NULL, document_key TEXT NOT NULL,
      evidence_key TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL,
      tags TEXT NOT NULL, checksum TEXT NOT NULL, pages INTEGER NOT NULL, format TEXT NOT NULL,
      blob_key TEXT,
      UNIQUE(scope, product, document_key, version)
    );
    CREATE TABLE IF NOT EXISTS knowledge_chunks (
      id INTEGER PRIMARY KEY, document_id INTEGER NOT NULL REFERENCES knowledge_documents(id),
      ordinal INTEGER NOT NULL, page INTEGER NOT NULL, text TEXT NOT NULL, model TEXT NOT NULL,
      embedding BLOB NOT NULL CHECK(length(embedding) = ${EMBEDDING_SIZE * 4})
    );
    CREATE INDEX IF NOT EXISTS knowledge_chunks_document ON knowledge_chunks(document_id, model);
  `);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const get = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const columns = new Set(all('PRAGMA table_info(knowledge_documents)').map(col => col.name));
  if (!columns.has('blob_key')) {
    db.exec('ALTER TABLE knowledge_documents ADD COLUMN blob_key TEXT');
  }

  const effectiveDocuments = `
    WITH revisions AS (
      SELECT *, ROW_NUMBER() OVER (
        PARTITION BY product, document_key ORDER BY (scope != '') DESC, version DESC
      ) AS revision
      FROM knowledge_documents WHERE scope IN ('', ?)
    ), active AS (SELECT * FROM revisions WHERE revision=1)
  `;
  const byVersion = (scope, product, key, version) => get(
    'SELECT * FROM knowledge_documents WHERE scope=? AND product=? AND document_key=? AND version=?',
    scope, product, key, version,
  );

  async function ingest({ scope, product, key, evidenceKey, title, source, tags = [], pdf, text, version }) {
    const format = pdf ? 'pdf' : 'text';
    const checksum = hash(pdf || text);
    if (version !== undefined) {
      const same = byVersion(scope, product, key, version);
      if (same?.checksum === checksum) {
        if (pdf && !same.blob_key) {
          const stored = await blobs.put(pdf, { contentType: 'application/pdf' });
          run('UPDATE knowledge_documents SET blob_key=? WHERE id=?', stored.key, same.id);
        }
        return;
      }
    }
    const parsed = pdf ? await parsePdf(pdf) : { pageCount: 1, pages: [{ page: 1, text }] };
    const chunks = splitPages(parsed.pages);
    const vectors = await embedTexts(chunks.map(chunk => `${title}\n${chunk.text}`));
    const blob = pdf ? await blobs.put(pdf, { contentType: 'application/pdf' }) : null;
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = get(effectiveDocuments + ' SELECT * FROM active WHERE product=? AND document_key=?', scope, product, key);
      if (version === undefined && current?.scope === scope && current.checksum === checksum &&
          current.title === title && current.tags === JSON.stringify(tags)) {
        if (blob && !current.blob_key) {
          run('UPDATE knowledge_documents SET blob_key=? WHERE id=?', blob.key, current.id);
        }
        const count = get('SELECT count(*) AS n FROM knowledge_chunks WHERE document_id=?', current.id).n;
        db.exec('COMMIT');
        return { key, evidenceKey: current.evidence_key, version: current.version, pages: current.pages, chunks: count, blobKey: current.blob_key || blob?.key || null, unchanged: true };
      }
      const next = version ?? (current?.version ?? 0) + 1;
      const existing = byVersion(scope, product, key, next);
      if (existing) {
        if (existing.checksum !== checksum) throw new AppError(409, '同一资料版本内容有变更，请使用新版本号。');
        if (blob && !existing.blob_key) {
          run('UPDATE knowledge_documents SET blob_key=? WHERE id=?', blob.key, existing.id);
        }
        db.exec('COMMIT');
        return;
      }
      const id = evidenceKey ?? `U-${hash([product, key].join(':')).slice(0, 8)}-v${next}`;
      const result = run(`INSERT INTO knowledge_documents
        (scope,product,document_key,evidence_key,version,title,source,tags,checksum,pages,format,blob_key)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, scope, product, key, id, next, title, source, JSON.stringify(tags),
      checksum, parsed.pageCount, format, blob?.key ?? null);
      chunks.forEach((chunk, index) => {
        run('INSERT INTO knowledge_chunks (document_id,ordinal,page,text,model,embedding) VALUES (?,?,?,?,?,?)',
          result.lastInsertRowid, index + 1, chunk.page, chunk.text, EMBEDDING_MODEL, vectors[index]);
      });
      db.exec('COMMIT');
      return { key, evidenceKey: id, version: next, pages: parsed.pageCount, chunks: chunks.length, blobKey: blob?.key ?? null, unchanged: false };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async function seed() {
    await prepareEmbeddings();
    for (const doc of [...documents].sort((a, b) => a.version - b.version)) {
      const specification = ['A-00', 'A-01'].includes(doc.id);
      const args = { scope: '', product: doc.product, key: specification ? 'daily-spec' : doc.id,
        evidenceKey: doc.id, title: doc.title, source: doc.id === 'A-01' ? '常备款产品规格 PDF' : doc.source,
        tags: doc.tags, text: doc.text, version: doc.version };
      if (doc.id === 'A-01') args.pdf = await readFile(specificationPdf);
      await ingest(args);
    }
  }

  let seeded;
  function ready() {
    return seeded ||= seed().catch(error => { seeded = undefined; throw error; });
  }

  return {
    ready,
    close: () => db.close(),
    async search(query, product, workspace) {
      await ready();
      const [vector] = await embedTexts([query], { query: true });
      const rows = all(effectiveDocuments + `
        SELECT active.*, chunk.ordinal, chunk.page, chunk.text, vec_distance_cosine(chunk.embedding, ?) AS distance
        FROM active JOIN knowledge_chunks AS chunk ON chunk.document_id=active.id
        WHERE active.product=? AND chunk.model=?`, workspace, vector, product, EMBEDDING_MODEL);
      const keywords = terms(query);
      return rows.map(row => {
        const tags = JSON.parse(row.tags);
        const keyword = lexicalOverlap(keywords, `${row.title} ${row.text} ${tags.join(' ')}`);
        const semantic = 1 - row.distance;
        return {
          id: row.ordinal > 1 ? `${row.evidence_key}-${row.ordinal}` : row.evidence_key, product: row.product,
          key: row.document_key,
          title: row.title, tags, text: row.text, version: row.version, page: row.page,
          source: row.format === 'pdf' ? `${row.source} · 第 ${row.page} 页` : row.source,
          semantic, keyword, score: semantic + keyword * 0.45,
          channels: [...(semantic >= 0.35 ? ['向量召回'] : []), ...(keyword > 0 ? ['关键词'] : [])],
        };
      }).filter(hit => hit.channels.length).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, 4);
    },
    async documents(workspace) {
      await ready();
      return all(effectiveDocuments + `
        SELECT active.document_key AS key, active.evidence_key AS evidenceKey, active.product,
          active.title, active.version, active.format, active.pages, (active.scope != '') AS uploaded,
          (active.blob_key IS NOT NULL) AS hasOriginal,
          (SELECT count(*) FROM knowledge_chunks WHERE document_id=active.id) AS chunks
        FROM active ORDER BY uploaded DESC, active.product, active.evidence_key`, workspace);
    },
    async documentPage(workspace, product, key, page) {
      await ready();
      const doc = get(effectiveDocuments + `
        SELECT id,title,format,pages FROM active WHERE product=? AND document_key=?`, workspace, product, key);
      if (!doc || page > doc.pages) throw new AppError(404, '找不到该资料页。');
      const parts = all('SELECT text FROM knowledge_chunks WHERE document_id=? AND page=? ORDER BY ordinal', doc.id, page);
      const text = parts.reduce((joined, part) => {
        if (!joined) return part.text;
        for (let size = Math.min(35, joined.length, part.text.length); size >= 6; size--) {
          if (joined.endsWith(part.text.slice(0, size))) return joined + part.text.slice(size);
        }
        return joined + '\n' + part.text;
      }, '');
      return { title: doc.title, format: doc.format, page, pages: doc.pages, text };
    },
    async documentFile(workspace, product, key, { download = false, expiresIn = 300 } = {}) {
      await ready();
      const doc = get(effectiveDocuments + `
        SELECT id,title,format,blob_key FROM active WHERE product=? AND document_key=?`, workspace, product, key);
      if (!doc || !doc.blob_key) throw new AppError(404, '该资料没有可预览或下载的原件。');
      const filename = doc.format === 'pdf' && !doc.title.toLowerCase().endsWith('.pdf') ? `${doc.title}.pdf` : doc.title;
      const contentType = doc.format === 'pdf' ? 'application/pdf' : 'application/octet-stream';
      const signed = await blobs.presign(doc.blob_key, {
        expiresIn,
        contentType,
        filename,
        disposition: download ? 'attachment' : 'inline',
      });
      if (signed) {
        return { mode: 's3', url: signed.url, expiresIn: signed.expiresIn, filename, title: doc.title, format: doc.format };
      }
      return { mode: 'local', blobKey: doc.blob_key, expiresIn, filename, title: doc.title, format: doc.format };
    },
    async readDocumentFile(workspace, product, key) {
      await ready();
      const doc = get(effectiveDocuments + `
        SELECT id,title,format,blob_key FROM active WHERE product=? AND document_key=?`, workspace, product, key);
      if (!doc || !doc.blob_key) throw new AppError(404, '该资料没有可预览或下载的原件。');
      const buffer = await blobs.get(doc.blob_key);
      if (!buffer) throw new AppError(404, '找不到资料原件。');
      const filename = doc.format === 'pdf' && !doc.title.toLowerCase().endsWith('.pdf') ? `${doc.title}.pdf` : doc.title;
      const contentType = doc.format === 'pdf' ? 'application/pdf' : 'application/octet-stream';
      return { buffer, contentType, filename, title: doc.title, format: doc.format };
    },
    async ingestPdf(workspace, { product, key, title, pdf }) {
      await ready();
      return ingest({ scope: workspace, product, key, title, source: title, pdf });
    },
  };
}
