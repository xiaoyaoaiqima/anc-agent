import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { load as loadVectorExtension } from 'sqlite-vec';
import { embedTexts, EMBEDDING_MODEL, EMBEDDING_SIZE, EMBED_BATCH } from './embedding.js';
import { createBlobStore } from './blob-store.js';
import { AppError } from './store.js';

// Bumped whenever chapter recognition or passage splitting changes, so older
// ready versions are never silently reused for a differently parsed re-upload.
const PARSE_VERSION = 3;
// Library evidence ids start above every plausible legacy passage id, so the
// N<digits> citation space never collides between the two databases.
export const PASSAGE_ID_OFFSET = 10_000_000;

// 中文 TXT 多为 GBK/GB18030：先按 UTF-8 解码，出现替换字符再回退到 GB18030。
// 单本导入和目录批量导入共用这一处，两条路径的编码判断必须一致。
export function decodeNovelText(bytes) {
  const strip = value => value.replace(/^\uFEFF/, '');
  const text = bytes.toString('utf8');
  if (!text.includes('\uFFFD')) return { text: strip(text), charset: 'UTF-8' };
  const decoded = new TextDecoder('gb18030').decode(bytes);
  if (decoded.includes('\uFFFD')) throw new AppError(422, '无法识别文件编码，请先另存为 UTF-8。');
  return { text: strip(decoded), charset: 'GB18030' };
}

// Symmetric per-vector absmax quantization to signed int8 (-127..127).
// Cosine distance is scale-invariant, so no separate scale factor is needed.
export function quantizeInt8(vector) {
  if (vector instanceof Int8Array) return vector;
  const out = new Int8Array(vector.length);
  let maxAbs = 0;
  for (let i = 0; i < vector.length; i++) {
    const abs = Math.abs(vector[i]);
    if (abs > maxAbs) maxAbs = abs;
  }
  if (maxAbs === 0) return out;
  const scale = 127 / maxAbs;
  for (let i = 0; i < vector.length; i++) {
    out[i] = Math.max(-127, Math.min(127, Math.round(vector[i] * scale)));
  }
  return out;
}
// Per turn and query vector, each document contributes at most this many passages.
const passagesPerChapter = 2;
const chaptersPerDocument = 3;
const passageSize = 340;
// Web-novel conventions plus the heading style this parser accepts.
// 「章」后面允许紧接标题文字：「第1746章三魂归位！」是常见排版。
const headingPattern = /^(第\s*([0-9零一二三四五六七八九十百千两]+)\s*章)\s*(.*)$/;
// 「回」「节」必须带分隔符或整行只有编号：正文里「第一回合交手」「第一节车厢」会被
// 「第X回/节」误吃，而网文的回目标题不会这么排。
const stanzaHeading = /^(第\s*([0-9零一二三四五六七八九十百千两]+)\s*[回节])(?:[\s：:、．.·\-－—~～（(]+(.*)|)$/;
const specialHeadings = /^(序章|楔子|前言|后记|尾声|终章|番外(?:之?\S*)?)(?:[\s：:－-]*(.*))?$/;
// 「序 仙佛大战」这类只有「序」加标题的写法，要有分隔符才认，避免把「序幕拉开」当标题。
const prologueHeading = /^序[\s　：:－-]+(\S.*)$/;
const digits = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

// Reads 章回-style numerals up to four digits: 十四 -> 14, 二百零三 -> 203.
function chineseNumber(text) {
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of text) {
    if (char in digits) digit = digits[char];
    else if (char === '十') { section += (digit || 1) * 10; digit = 0; }
    else if (char === '百') { section += (digit || 1) * 100; digit = 0; }
    else if (char === '千') { section += (digit || 1) * 1000; digit = 0; }
    else if (char === '万') { section = (section + digit) * 10000; total += section; section = 0; digit = 0; }
    else return null;
  }
  return total + section + digit;
}

// Groups a cleaned chapter body into retrieval passages of whole sentences and
// records the original line span of every passage for source citations.
export function splitBody(body, size = passageSize) {
  const paragraphs = body.split('\n');
  const passages = [];
  let current = [];
  let chars = 0;
  const flush = () => {
    if (current.length) {
      passages.push({ text: current.map(paragraph => paragraph.text).join('\n'),
        firstLine: current[0].line, lastLine: current.at(-1).line });
      current = [];
      chars = 0;
    }
  };
  const hardSplit = paragraph => {
    const pieces = paragraph.text.match(new RegExp(`[^。！？；!?;]{1,${size}}[。！？；!?;]?`, 'gu')) ?? [];
    for (const piece of pieces) {
      if (piece.trim()) passages.push({ text: piece, firstLine: paragraph.line, lastLine: paragraph.line });
    }
  };
  for (const [index, text] of paragraphs.entries()) {
    const paragraph = { text, line: index + 1 };
    if (chars + text.length > size * 1.35 && text.length > size) {
      flush();
      hardSplit(paragraph);
      flush();
      continue;
    }
    if (chars + text.length > size) flush();
    current.push(paragraph);
    chars += text.length;
    if (chars >= size) flush();
  }
  flush();
  return passages;
}

// Splits raw TXT into chapters. Everything before the first heading becomes a
// 作品信息 chapter so title, author and synopsis stay readable and searchable.
// A text without any heading counts as a short story in a single chapter.
export function parseChapters(text) {
  const lines = text.split('\n').map(line => line.replace(/^\s+/, '').trimEnd());
  const headings = [];
  for (const [index, line] of lines.entries()) {
    const standard = headingPattern.exec(line);
    if (standard) {
      headings.push({ index, label: standard[1], title: standard[3] || standard[1], number: chineseNumber(standard[2]) });
      continue;
    }
    const stanza = stanzaHeading.exec(line);
    if (stanza) {
      headings.push({ index, label: stanza[1], title: stanza[3] || stanza[1], number: chineseNumber(stanza[2]) });
      continue;
    }
    const special = specialHeadings.exec(line);
    if (special && line.length < 40) headings.push({ index, label: special[1], title: special[2] || special[1], number: null });
    const prologue = prologueHeading.exec(line);
    if (prologue && line.length < 40) headings.push({ index, label: '序', title: prologue[1].trim(), number: null });
  }
  if (!headings.length) {
    const body = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (!body) throw new AppError(422, '没有可识别的正文。');
    return [{ ordinal: 1, number: null, label: '全文', title: '全文', body, firstLine: 1, lastLine: lines.length }];
  }
  const chapters = [];
  if (headings[0].index > 0) {
    const front = lines.slice(0, headings[0].index).join('\n').trim();
    if (front.length >= 12) chapters.push({ ordinal: 1, number: 0, label: '卷首', title: '作品信息', body: front, firstLine: 1, lastLine: headings[0].index });
  }
  headings.forEach((heading, position) => {
    const end = position + 1 < headings.length ? headings[position + 1].index : lines.length;
    const body = lines.slice(heading.index + 1, end).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    chapters.push({ ordinal: chapters.length + 1, number: heading.number, label: heading.label, title: heading.title,
      body, firstLine: heading.index + 1, lastLine: end });
  });
  // 空章不入目录：目录与正文重复的标题会产生一个没有内容的章节，并入上一章。
  for (let index = chapters.length - 1; index > 0; index--) {
    const chapter = chapters[index];
    if (chapter.body.trim()) continue;
    const previous = chapters[index - 1];
    previous.body = [previous.body, `${chapter.label} ${chapter.title}`.trim()].filter(Boolean).join('\n').trim();
    previous.lastLine = chapter.lastLine;
    chapters.splice(index, 1);
  }
  chapters.forEach((chapter, index) => { chapter.ordinal = index + 1; });
  if (!chapters.some(chapter => chapter.body.trim())) throw new AppError(422, '识别到了章节标题，但没有正文。');
  return chapters;
}

export function createNovelLibrary({ path, embed = embedTexts, blobs = createBlobStore() } = {}) {
  if (!path || path === ':memory:') throw new Error('小说库需要持久化数据库路径。');
  mkdirSync(dirname(path), { recursive: true });
  const database = new DatabaseSync(path, { allowExtension: true });
  loadVectorExtension(database);
  database.enableLoadExtension(false);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS novel_documents (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, title TEXT NOT NULL,
      active_version_id TEXT, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS novel_versions (
      id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES novel_documents(id) ON DELETE CASCADE,
      content_hash TEXT NOT NULL, parse_version INTEGER NOT NULL, embed_model TEXT,
      chapter_count INTEGER, status TEXT NOT NULL CHECK(status IN ('processing','ready','failed')),
      error TEXT, raw_blob_key TEXT NOT NULL, created_at INTEGER NOT NULL,
      UNIQUE(document_id, content_hash, parse_version)
    );
    CREATE TABLE IF NOT EXISTS novel_chapters (
      id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES novel_versions(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL, number INTEGER, label TEXT NOT NULL, title TEXT NOT NULL,
      body TEXT NOT NULL, first_line INTEGER NOT NULL, last_line INTEGER NOT NULL,
      UNIQUE(version_id, ordinal)
    );
    CREATE TABLE IF NOT EXISTS novel_passages (
      id TEXT PRIMARY KEY, chapter_id TEXT NOT NULL REFERENCES novel_chapters(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL, body TEXT NOT NULL, first_line INTEGER NOT NULL, last_line INTEGER NOT NULL,
      model TEXT, embedding BLOB CHECK(embedding IS NULL OR length(embedding) = ${EMBEDDING_SIZE})
    );
    CREATE TABLE IF NOT EXISTS novel_ingest_jobs (
      id TEXT PRIMARY KEY, version_id TEXT NOT NULL REFERENCES novel_versions(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK(status IN ('pending','running','done','failed')),
      stage TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS novel_passages_chapter ON novel_passages(chapter_id);
  `);
  const run = (sql, ...args) => database.prepare(sql).run(...args);
  const get = (sql, ...args) => database.prepare(sql).get(...args);
  const all = (sql, ...args) => database.prepare(sql).all(...args);
  const transaction = action => {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };
  let running = false;
  let stopped = false;

  // One worker at a time. A job left 'running' by a crash is re-queued on startup
  // and rerun against the same version, so retrying never duplicates passages.
  const unfinished = all("SELECT j.id,j.version_id FROM novel_ingest_jobs j WHERE j.status IN ('running','pending')");
  for (const stale of unfinished) {
    transaction(() => {
      run("UPDATE novel_versions SET status='processing' WHERE id=? AND status='processing'", stale.version_id);
      run("UPDATE novel_ingest_jobs SET status='pending',stage=NULL WHERE id=?", stale.id);
    });
  }
  if (unfinished.length) queueMicrotask(() => void drain());

  async function createVersion(documentId, text) {
    const contentHash = createHash('sha256').update(text, 'utf8').digest('hex');
    const existing = get(`SELECT id,status FROM novel_versions
      WHERE document_id=? AND content_hash=? AND parse_version=?`, documentId, contentHash, PARSE_VERSION);
    if (existing && existing.status !== 'failed') {
      return { id: existing.id, jobId: get("SELECT id FROM novel_ingest_jobs WHERE version_id=? ORDER BY created_at DESC", existing.id)?.id ?? null, reused: true };
    }
    const stored = await blobs.put(text, { contentType: 'text/plain; charset=utf-8' });
    return transaction(() => {
      const reused = get(`SELECT id,status FROM novel_versions
        WHERE document_id=? AND content_hash=? AND parse_version=?`, documentId, contentHash, PARSE_VERSION);
      if (reused) {
        if (reused.status === 'failed') {
          run("UPDATE novel_versions SET status='processing',error=NULL,raw_blob_key=? WHERE id=?", stored.key, reused.id);
          return { id: reused.id, jobId: enqueue(reused.id).id, reused: true };
        }
        return { id: reused.id, jobId: get("SELECT id FROM novel_ingest_jobs WHERE version_id=? ORDER BY created_at DESC", reused.id)?.id ?? null, reused: true };
      }
      const id = randomUUID();
      run(`INSERT INTO novel_versions(id,document_id,content_hash,parse_version,status,raw_blob_key,created_at)
        VALUES (?,?,?,?, 'processing',?,?)`, id, documentId, contentHash, PARSE_VERSION, stored.key, Date.now());
      return { id, jobId: enqueue(id).id };
    });
  }
  function enqueue(versionId) {
    const job = { id: randomUUID(), createdAt: Date.now() };
    run(`INSERT INTO novel_ingest_jobs(id,version_id,status,updated_at,created_at)
      VALUES (?,?, 'pending',?,?)`, job.id, versionId, job.createdAt, job.createdAt);
    queueMicrotask(() => void drain());
    return job;
  }
  async function drain() {
    if (running || stopped) return;
    running = true;
    try {
      while (!stopped) {
        const job = get("SELECT id,version_id,attempts FROM novel_ingest_jobs WHERE status='pending' ORDER BY created_at,rowid LIMIT 1");
        if (!job) break;
        transaction(() => run("UPDATE novel_ingest_jobs SET status='running',stage='识别章节',attempts=attempts+1,updated_at=? WHERE id=?", Date.now(), job.id));
        try {
          await process(job.id, job.version_id);
        } catch (error) {
          if (stopped) break;
          const message = error instanceof AppError ? error.message : '导入处理失败，请稍后重试。';
          transaction(() => {
            run("UPDATE novel_versions SET status='failed',error=? WHERE id=?", message, job.version_id);
            run("UPDATE novel_ingest_jobs SET status='failed',error=?,stage=NULL,updated_at=? WHERE id=?", message, Date.now(), job.id);
          });
        }
      }
    } finally { running = false; }
  }
  async function process(jobId, versionId) {
    const version = get('SELECT raw_blob_key,document_id FROM novel_versions WHERE id=?', versionId);
    if (!version) throw new AppError(404, '找不到导入版本。');
    const mark = stage => run('UPDATE novel_ingest_jobs SET stage=?,updated_at=? WHERE id=?', stage, Date.now(), jobId);
    const rawText = await blobs.getText(version.raw_blob_key);
    if (stopped) return;
    if (rawText === null) throw new AppError(404, '找不到作品原件。');
    const chapters = parseChapters(rawText);
    mark('清洗与切分');
    transaction(() => {
      run('DELETE FROM novel_passages WHERE chapter_id IN (SELECT id FROM novel_chapters WHERE version_id=?)', versionId);
      run('DELETE FROM novel_chapters WHERE version_id=?', versionId);
      for (const chapter of chapters) {
        const id = randomUUID();
        run(`INSERT INTO novel_chapters(id,version_id,ordinal,number,label,title,body,first_line,last_line)
          VALUES (?,?,?,?,?,?,?,?,?)`, id, versionId, chapter.ordinal, chapter.number, chapter.label, chapter.title,
          chapter.body, chapter.firstLine, chapter.lastLine);
        for (const [index, passage] of splitBody(chapter.body).entries()) {
          run(`INSERT INTO novel_passages(id,chapter_id,ordinal,body,first_line,last_line)
            VALUES (?,?,?,?,?,?)`, randomUUID(), id, index + 1, passage.text, passage.firstLine, passage.lastLine);
        }
      }
    });
    mark('生成索引');
    // Embed in batches without holding a write transaction, so readers keep working mid-import.
    const pending = all(`SELECT p.id,p.body FROM novel_passages p JOIN novel_chapters c ON c.id=p.chapter_id
      WHERE c.version_id=? AND p.embedding IS NULL ORDER BY c.ordinal,p.ordinal`, versionId);
    for (let start = 0; start < pending.length; start += EMBED_BATCH) {
      const vectors = await embed(pending.slice(start, start + EMBED_BATCH).map(row => row.body));
      if (stopped) return;
      transaction(() => {
        for (const [index, vector] of vectors.entries()) {
          const quantized = quantizeInt8(vector);
          run('UPDATE novel_passages SET embedding=?,model=? WHERE id=?',
            Buffer.from(quantized.buffer, quantized.byteOffset, quantized.byteLength), EMBEDDING_MODEL, pending[start + index].id);
        }
        run("UPDATE novel_ingest_jobs SET stage=?,updated_at=? WHERE id=?",
          `生成索引 ${Math.min(start + EMBED_BATCH, pending.length)}/${pending.length}`, Date.now(), jobId);
      });
    }
    const chapterCount = get('SELECT count(*) AS n FROM novel_chapters WHERE version_id=?', versionId).n;
    transaction(() => {
      run("UPDATE novel_versions SET status='ready',embed_model=?,chapter_count=? WHERE id=?",
        EMBEDDING_MODEL, chapterCount, versionId);
      run('UPDATE novel_documents SET active_version_id=? WHERE id=?', versionId, version.document_id);
      run("UPDATE novel_ingest_jobs SET status='done',stage=NULL,updated_at=? WHERE id=?", Date.now(), jobId);
    });
  }

  const workColumns = `d.id,d.title,d.created_at AS createdAt,d.active_version_id AS activeVersionId,
    v.status AS servingStatus,v.error AS servingError,v.chapter_count AS chapterCount,
    (SELECT count(*) FROM novel_passages p JOIN novel_chapters c ON c.id=p.chapter_id WHERE c.version_id=d.active_version_id) AS passages,
    (SELECT j.stage FROM novel_ingest_jobs j JOIN novel_versions v2 ON v2.id=j.version_id
      WHERE v2.document_id=d.id AND j.status IN ('pending','running') ORDER BY j.created_at DESC LIMIT 1) AS stage,
    (SELECT v3.status FROM novel_versions v3 WHERE v3.document_id=d.id ORDER BY v3.created_at DESC,v3.rowid DESC LIMIT 1) AS latestStatus,
    (SELECT v3.error FROM novel_versions v3 WHERE v3.document_id=d.id ORDER BY v3.created_at DESC,v3.rowid DESC LIMIT 1) AS latestError`;
  // The work surface reports the newest job so processing and failures are visible,
  // while chapters keep coming from the active version until a new one is ready.
  const toWork = ({ servingStatus, servingError, latestStatus, latestError, ...work }) => {
    const status = latestStatus === 'processing' || latestStatus === 'failed' ? latestStatus : servingStatus;
    return { ...work, status, error: status === 'failed' ? latestError : servingError, ready: servingStatus === 'ready' };
  };
  // A work stored with an empty workspace is shared, like the seeded brand documents.
  const visible = workspace => `(d.workspace='${workspace.replace(/'/g, "''")}' OR d.workspace='')`;
  const owned = (workspace, id) => {
    const work = get(`SELECT ${workColumns} FROM novel_documents d
      LEFT JOIN novel_versions v ON v.id=d.active_version_id
      WHERE d.id=? AND ${visible(workspace)}`, id);
    if (!work) throw new AppError(404, '找不到这部作品。');
    return toWork(work);
  };
  const activeChapters = (workspace, id) => {
    const work = owned(workspace, id);
    if (!work.ready) throw new AppError(409, '这部作品还在建立索引，暂时无法阅读。');
    return { work, chapters: all(`SELECT ordinal,number,label,title,LENGTH(body) AS size FROM novel_chapters
      WHERE version_id=? ORDER BY ordinal`, work.activeVersionId) };
  };
  // Shared works are read-only through the app; only the CLI (workspace '') can re-version them.
  const writableScope = (workspace, id) => {
    const owner = get('SELECT workspace FROM novel_documents WHERE id=?', id);
    if (!owner || (owner.workspace !== workspace && owner.workspace !== '')) throw new AppError(404, '找不到这部作品。');
    if (owner.workspace === '' && workspace !== '') throw new AppError(403, '内置作品通过导入脚本更新。');
    return owner;
  };
  const readyScope = workspace => `d.active_version_id IS NOT NULL AND v.status='ready' AND ${visible(workspace)}`;
  const scopedVersions = (workspace, documentIds) => {
    const rows = all(`SELECT d.id AS documentId,d.title,v.id AS versionId FROM novel_documents d
      JOIN novel_versions v ON v.id=d.active_version_id WHERE ${readyScope(workspace)}`);
    if (!documentIds?.length) return rows;
    const chosen = new Set(documentIds);
    return rows.filter(row => chosen.has(row.documentId));
  };

  return {
    close: () => { stopped = true; database.close(); },
    // Compact planner catalog: what the model may route a question towards.
    catalog(workspace) {
      return all(`SELECT d.id,d.title,v.chapter_count AS chapters FROM novel_documents d
        JOIN novel_versions v ON v.id=d.active_version_id WHERE ${readyScope(workspace)}
        ORDER BY d.created_at DESC,d.rowid`);
    },
    // Nearest passages per query vector. documentIds is a hard filter (user-pinned
    // scope); priorityIds only tilts the per-book quota — routed books get the full
    // allowance while every other book keeps a minimal one, so a wrong model guess
    // can slow the right book down but never exclude it.
    searchByVectors(workspace, vectors, documentIds = null, priorityIds = null) {
      const versions = scopedVersions(workspace, documentIds);
      if (!versions.length || !vectors.length) return [];
      const priority = new Set(priorityIds ?? []);
      const capFor = documentId => priority.size && !priority.has(documentId)
        ? { chapters: 1, passages: 1 }
        : { chapters: chaptersPerDocument, passages: passagesPerChapter };
      const hits = [];
      for (const vector of vectors) {
        const quantized = quantizeInt8(vector);
        const queryBytes = Buffer.from(quantized.buffer, quantized.byteOffset, quantized.byteLength);
        const found = new Map();
        for (const { documentId, title, versionId } of versions) {
          const cap = capFor(documentId);
          const candidateLimit = cap.chapters === 1 ? cap.passages : Math.max(cap.passages * cap.chapters * 10, 60);
          const rows = all(`SELECT p.rowid,p.body,p.first_line AS firstLine,p.last_line AS lastLine,
            c.id AS chapterId,c.label,c.title AS chapterTitle,
            1 - vec_distance_cosine(vec_int8(p.embedding), vec_int8(?)) AS score
            FROM novel_passages p JOIN novel_chapters c ON c.id=p.chapter_id
            WHERE c.version_id=? AND p.embedding IS NOT NULL ORDER BY score DESC LIMIT ?`, queryBytes, versionId, candidateLimit);
          const chapters = new Map();
          for (const row of rows) {
            const taken = chapters.get(row.chapterId) ?? 0;
            if (taken >= cap.passages) continue;
            chapters.set(row.chapterId, taken + 1);
            const id = `N${PASSAGE_ID_OFFSET + row.rowid}`;
            if (!found.has(id)) {
              found.set(id, { id, documentId, book: title, title: `《${title}》${row.label === row.chapterTitle ? row.label : `${row.label} ${row.chapterTitle}`}`,
                source: `原始 TXT 第 ${row.firstLine}–${row.lastLine} 行`, firstLine: row.firstLine, lastLine: row.lastLine,
                chapter: row.label, text: row.body, score: row.score });
            }
            if ([...chapters.values()].reduce((sum, n) => sum + n, 0) >= cap.passages * cap.chapters) break;
          }
        }
        hits.push(...found.values());
      }
      return hits;
    },
    works(workspace) {
      return all(`SELECT ${workColumns} FROM novel_documents d
        LEFT JOIN novel_versions v ON v.id=d.active_version_id
        WHERE ${visible(workspace)} ORDER BY d.created_at DESC,d.rowid`).map(toWork);
    },
    work(workspace, id) {
      const work = owned(workspace, id);
      const versions = all(`SELECT id,status,chapter_count AS chapterCount,error,created_at AS createdAt
        FROM novel_versions WHERE document_id=? ORDER BY created_at DESC`, id);
      return { ...work, versions };
    },
    async import(workspace, { title, text }) {
      // 同名作品重复导入走新版本，不要生成第二份作品（重复上传同一文件时靠内容哈希复用）。
      const existing = get('SELECT id FROM novel_documents WHERE workspace=? AND title=? ORDER BY created_at LIMIT 1', workspace, title);
      if (existing) {
        const version = await createVersion(existing.id, text);
        return { id: existing.id, versionId: version.id, jobId: version.jobId };
      }
      const id = randomUUID();
      run('INSERT INTO novel_documents(id,workspace,title,created_at) VALUES (?,?,?,?)', id, workspace, title, Date.now());
      const version = await createVersion(id, text);
      return { id, versionId: version.id, jobId: version.jobId };
    },
    async importVersion(workspace, id, text) {
      writableScope(workspace, id);
      return await createVersion(id, text);
    },
    chapters: (workspace, id) => activeChapters(workspace, id).chapters,
    readChapter(workspace, id, ordinal) {
      const { work } = activeChapters(workspace, id);
      const chapter = get(`SELECT ordinal,number,label,title,body,first_line,last_line FROM novel_chapters
        WHERE version_id=? AND ordinal=?`, work.activeVersionId, ordinal);
      if (!chapter) throw new AppError(404, '未找到该章节。');
      const neighbours = all(`SELECT ordinal,title FROM novel_chapters WHERE version_id=? AND ordinal IN (?,?)`,
        work.activeVersionId, ordinal - 1, ordinal + 1);
      // The reader and the legacy built-in route both read `text`.
      const { body, ...rest } = chapter;
      return { ...rest, text: body, work: { id: work.id, title: work.title },
        previous: neighbours.find(row => row.ordinal === ordinal - 1) ?? null,
        next: neighbours.find(row => row.ordinal === ordinal + 1) ?? null };
    },
  };
}
