import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createBlobStore } from '../blob-store.js';
import { AppError } from '../store.js';

const sha256 = text => createHash('sha256').update(text, 'utf8').digest('hex');

export function createWritingStore({ path = ':memory:', blobs = createBlobStore() } = {}) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS writing_works (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      title TEXT NOT NULL,
      bible_md TEXT NOT NULL DEFAULT '',
      outline_md TEXT NOT NULL DEFAULT '',
      canon_revision INTEGER NOT NULL DEFAULT 0,
      dirty_from_chapter INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS writing_chapters (
      id TEXT PRIMARY KEY,
      work_id TEXT NOT NULL REFERENCES writing_works(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      title TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      active_version_id TEXT,
      summary TEXT NOT NULL DEFAULT '',
      needs_review INTEGER NOT NULL DEFAULT 0,
      review_reason TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE(work_id, ordinal)
    );
    CREATE TABLE IF NOT EXISTS writing_chapter_versions (
      id TEXT PRIMARY KEY,
      chapter_id TEXT NOT NULL REFERENCES writing_chapters(id) ON DELETE CASCADE,
      parent_version_id TEXT,
      base_canon_revision INTEGER NOT NULL,
      body_blob_key TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      char_count INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','committed','rejected')),
      review_json TEXT,
      context_manifest_json TEXT,
      model_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS writing_ideation_sessions (
      id TEXT PRIMARY KEY,
      workspace TEXT NOT NULL,
      title TEXT NOT NULL,
      messages_json TEXT NOT NULL DEFAULT '[]',
      prompt_json TEXT,
      pitch_json TEXT,
      bible_md TEXT NOT NULL DEFAULT '',
      adopted_work_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS writing_works_workspace ON writing_works(workspace, updated_at DESC);
    CREATE INDEX IF NOT EXISTS writing_chapters_work ON writing_chapters(work_id, ordinal);
    CREATE INDEX IF NOT EXISTS writing_versions_chapter ON writing_chapter_versions(chapter_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS writing_ideation_workspace ON writing_ideation_sessions(workspace, updated_at DESC);
  `);

  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const ideationCols = new Set(all('PRAGMA table_info(writing_ideation_sessions)').map(c => c.name));
  if (!ideationCols.has('prompt_json')) {
    db.exec('ALTER TABLE writing_ideation_sessions ADD COLUMN prompt_json TEXT');
  }
  const transaction = action => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  const toWork = row => row && ({
    id: row.id,
    title: row.title,
    bibleMd: row.bible_md,
    outlineMd: row.outline_md,
    canonRevision: row.canon_revision,
    dirtyFromChapter: row.dirty_from_chapter ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  const toChapter = row => row && ({
    id: row.id,
    workId: row.work_id,
    ordinal: row.ordinal,
    title: row.title,
    goal: row.goal,
    activeVersionId: row.active_version_id ?? null,
    summary: row.summary,
    needsReview: Boolean(row.needs_review),
    reviewReason: row.review_reason ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });

  const toVersion = row => row && ({
    id: row.id,
    chapterId: row.chapter_id,
    parentVersionId: row.parent_version_id ?? null,
    baseCanonRevision: row.base_canon_revision,
    bodyBlobKey: row.body_blob_key,
    contentHash: row.content_hash,
    charCount: row.char_count,
    status: row.status,
    review: row.review_json ? JSON.parse(row.review_json) : null,
    contextManifest: row.context_manifest_json ? JSON.parse(row.context_manifest_json) : null,
    modelId: row.model_id ?? null,
    createdAt: row.created_at,
  });

  const toIdeation = row => {
    if (!row) return null;
    const messages = JSON.parse(row.messages_json || '[]');
    const prompt = row.prompt_json ? JSON.parse(row.prompt_json) : null;
    const pitch = row.pitch_json ? JSON.parse(row.pitch_json) : null;
    return {
      id: row.id,
      title: row.title,
      messages,
      messageCount: messages.length,
      prompt,
      pitch,
      bibleMd: row.bible_md || '',
      adoptedWorkId: row.adopted_work_id ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  };

  const ownedIdeation = (workspace, sessionId) => {
    const row = get('SELECT * FROM writing_ideation_sessions WHERE id=? AND workspace=?', sessionId, workspace);
    if (!row) throw new AppError(404, '找不到该灵感会话。');
    return row;
  };

  const ownedWork = (workspace, workId) => {
    const work = get('SELECT * FROM writing_works WHERE id=? AND workspace=?', workId, workspace);
    if (!work) throw new AppError(404, '找不到该创作作品。');
    return work;
  };

  const ownedChapter = (workspace, workId, chapterId) => {
    const work = ownedWork(workspace, workId);
    const chapter = get('SELECT * FROM writing_chapters WHERE id=? AND work_id=?', chapterId, work.id);
    if (!chapter) throw new AppError(404, '找不到该章节。');
    return { work, chapter };
  };

  return {
    blobs,
    close: () => db.close(),

    listIdeationSessions(workspace) {
      return all('SELECT * FROM writing_ideation_sessions WHERE workspace=? ORDER BY updated_at DESC, rowid DESC', workspace)
        .map(row => {
          const item = toIdeation(row);
          return {
            id: item.id,
            title: item.title,
            messageCount: item.messageCount,
            pitchTitle: item.pitch?.title ?? null,
            adoptedWorkId: item.adoptedWorkId,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          };
        });
    },

    createIdeationSession(workspace, { title = '新灵感对话' } = {}) {
      const id = randomUUID();
      const now = Date.now();
      run(`INSERT INTO writing_ideation_sessions(id,workspace,title,messages_json,pitch_json,bible_md,adopted_work_id,created_at,updated_at)
        VALUES (?,?,?,'[]',NULL,'',NULL,?,?)`, id, workspace, title, now, now);
      return toIdeation(get('SELECT * FROM writing_ideation_sessions WHERE id=?', id));
    },

    getIdeationSession(workspace, sessionId) {
      return toIdeation(ownedIdeation(workspace, sessionId));
    },

    updateIdeationSession(workspace, sessionId, { title, messages, prompt, pitch, bibleMd, adoptedWorkId } = {}) {
      const existing = ownedIdeation(workspace, sessionId);
      const nextTitle = title !== undefined ? title : existing.title;
      const nextMessages = messages !== undefined ? JSON.stringify(messages) : existing.messages_json;
      const nextPrompt = prompt !== undefined ? (prompt ? JSON.stringify(prompt) : null) : existing.prompt_json;
      const nextPitch = pitch !== undefined ? (pitch ? JSON.stringify(pitch) : null) : existing.pitch_json;
      const nextBible = bibleMd !== undefined ? bibleMd : existing.bible_md;
      const nextAdopted = adoptedWorkId !== undefined ? adoptedWorkId : existing.adopted_work_id;
      const now = Date.now();
      run(`UPDATE writing_ideation_sessions
        SET title=?,messages_json=?,prompt_json=?,pitch_json=?,bible_md=?,adopted_work_id=?,updated_at=?
        WHERE id=?`, nextTitle, nextMessages, nextPrompt, nextPitch, nextBible, nextAdopted, now, existing.id);
      return toIdeation(get('SELECT * FROM writing_ideation_sessions WHERE id=?', existing.id));
    },

    deleteIdeationSession(workspace, sessionId) {
      const existing = ownedIdeation(workspace, sessionId);
      run('DELETE FROM writing_ideation_sessions WHERE id=?', existing.id);
      return { ok: true, id: existing.id };
    },

    listWorks(workspace) {
      return all(`SELECT w.*,
        (SELECT count(*) FROM writing_chapters c WHERE c.work_id=w.id) AS chapter_count,
        (SELECT count(*) FROM writing_chapters c WHERE c.work_id=w.id AND c.active_version_id IS NOT NULL) AS committed_count
        FROM writing_works w WHERE w.workspace=? ORDER BY w.updated_at DESC`, workspace)
        .map(row => ({ ...toWork(row), chapterCount: row.chapter_count, committedCount: row.committed_count }));
    },

    createWork(workspace, { title, bibleMd = '', outlineMd = '' }) {
      const id = randomUUID();
      const now = Date.now();
      run(`INSERT INTO writing_works(id,workspace,title,bible_md,outline_md,canon_revision,dirty_from_chapter,created_at,updated_at)
        VALUES (?,?,?,?,?,0,NULL,?,?)`, id, workspace, title, bibleMd, outlineMd, now, now);
      return this.getWork(workspace, id);
    },

    getWork(workspace, workId) {
      const work = ownedWork(workspace, workId);
      const chapters = all('SELECT * FROM writing_chapters WHERE work_id=? ORDER BY ordinal', work.id).map(toChapter);
      return { ...toWork(work), chapters };
    },

    updateWork(workspace, workId, { title, bibleMd, outlineMd }) {
      const work = ownedWork(workspace, workId);
      const now = Date.now();
      const nextTitle = title ?? work.title;
      const nextBible = bibleMd ?? work.bible_md;
      const nextOutline = outlineMd ?? work.outline_md;
      const canonBump = (bibleMd !== undefined && bibleMd !== work.bible_md) ? 1 : 0;
      run(`UPDATE writing_works SET title=?,bible_md=?,outline_md=?,canon_revision=canon_revision+?,updated_at=? WHERE id=?`,
        nextTitle, nextBible, nextOutline, canonBump, now, work.id);
      return this.getWork(workspace, work.id);
    },

    applyOutline(workspace, workId, { outlineMd, chapters = [] }) {
      const work = ownedWork(workspace, workId);
      if (!work.bible_md.trim()) throw new AppError(400, '请先确认作品背景与设定卡，再锁定情节大纲。');
      const now = Date.now();
      transaction(() => {
        run('UPDATE writing_works SET outline_md=?,updated_at=? WHERE id=?', outlineMd, now, work.id);
        for (const item of chapters) {
          const ordinal = Number(item.ordinal);
          if (!Number.isInteger(ordinal) || ordinal < 1) throw new AppError(400, '分章章序必须是正整数。');
          const title = String(item.title || '').trim();
          const goal = String(item.goal || '').trim();
          if (!title) throw new AppError(400, `第 ${ordinal} 章缺少标题。`);
          const existing = get('SELECT id,active_version_id FROM writing_chapters WHERE work_id=? AND ordinal=?', work.id, ordinal);
          if (existing) {
            // Keep committed chapter title/body intact; only update goal or uncommitted chapter title.
            if (existing.active_version_id) {
              run('UPDATE writing_chapters SET goal=?,updated_at=? WHERE id=?', goal, now, existing.id);
            } else {
              run('UPDATE writing_chapters SET title=?,goal=?,updated_at=? WHERE id=?', title, goal, now, existing.id);
            }
          } else {
            run(`INSERT INTO writing_chapters(id,work_id,ordinal,title,goal,active_version_id,summary,needs_review,review_reason,created_at,updated_at)
              VALUES (?,?,?,?,?,NULL,'',0,NULL,?,?)`, randomUUID(), work.id, ordinal, title, goal, now, now);
          }
        }
      });
      return this.getWork(workspace, work.id);
    },

    async createChapter(workspace, workId, { ordinal, title, goal = '', body, summary = '', commit = false }) {
      const work = ownedWork(workspace, workId);
      const nextOrdinal = ordinal ?? ((get('SELECT MAX(ordinal) AS n FROM writing_chapters WHERE work_id=?', work.id)?.n ?? 0) + 1);
      if (!Number.isInteger(nextOrdinal) || nextOrdinal < 1) throw new AppError(400, '章序必须是正整数。');
      const stored = body !== undefined ? await blobs.put(body, { contentType: 'text/plain; charset=utf-8' }) : null;
      const now = Date.now();
      const chapterId = randomUUID();
      let versionId = null;
      transaction(() => {
        const duplicate = get('SELECT id FROM writing_chapters WHERE work_id=? AND ordinal=?', work.id, nextOrdinal);
        if (duplicate) throw new AppError(409, `第 ${nextOrdinal} 章已存在。`);
        if (stored && commit) versionId = randomUUID();
        run(`INSERT INTO writing_chapters(id,work_id,ordinal,title,goal,active_version_id,summary,needs_review,review_reason,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,0,NULL,?,?)`,
        chapterId, work.id, nextOrdinal, title, goal, versionId, commit ? summary : '', now, now);
        if (stored) {
          const vid = versionId ?? randomUUID();
          const status = commit ? 'committed' : 'draft';
          run(`INSERT INTO writing_chapter_versions
            (id,chapter_id,parent_version_id,base_canon_revision,body_blob_key,content_hash,char_count,status,review_json,context_manifest_json,model_id,created_at)
            VALUES (?,?,NULL,?,?,?,?,?,NULL,NULL,NULL,?)`,
          vid, chapterId, work.canon_revision, stored.key, sha256(body), body.length, status, now);
          if (commit) {
            run('UPDATE writing_works SET canon_revision=canon_revision+1,updated_at=? WHERE id=?', now, work.id);
          }
        }
      });
      return this.getChapter(workspace, work.id, chapterId);
    },

    async getChapter(workspace, workId, chapterId) {
      const { chapter } = ownedChapter(workspace, workId, chapterId);
      const versions = all('SELECT * FROM writing_chapter_versions WHERE chapter_id=? ORDER BY created_at DESC, rowid DESC', chapter.id)
        .map(toVersion);
      let activeBody = null;
      if (chapter.active_version_id) {
        const active = versions.find(v => v.id === chapter.active_version_id);
        if (active) activeBody = await blobs.getText(active.bodyBlobKey);
      }
      return { ...toChapter(chapter), activeBody, versions };
    },

    async getVersionBody(workspace, workId, chapterId, versionId) {
      const { chapter } = ownedChapter(workspace, workId, chapterId);
      const version = get('SELECT * FROM writing_chapter_versions WHERE id=? AND chapter_id=?', versionId, chapter.id);
      if (!version) throw new AppError(404, '找不到该章节版本。');
      const body = await blobs.getText(version.body_blob_key);
      if (body === null) throw new AppError(404, '找不到版本正文内容。');
      return { ...toVersion(version), body };
    },

    // Returns committed chapters strictly before `beforeOrdinal` (hard time-point isolation).
    async committedBefore(workspace, workId, beforeOrdinal) {
      const work = ownedWork(workspace, workId);
      const rows = all(`
        SELECT c.*, v.id AS ver_id, v.body_blob_key AS ver_blob_key, v.content_hash AS ver_hash
        FROM writing_chapters c
        JOIN writing_chapter_versions v ON v.id = c.active_version_id
        WHERE c.work_id=? AND c.ordinal < ? AND c.active_version_id IS NOT NULL
        ORDER BY c.ordinal ASC
      `, work.id, beforeOrdinal);
      return rows.map(row => ({
        ...toChapter(row),
        versionId: row.ver_id,
        bodyBlobKey: row.ver_blob_key,
        contentHash: row.ver_hash,
      }));
    },

    async createDraftVersion(workspace, workId, chapterId, { body, baseCanonRevision, review = null, contextManifest = null, modelId = null }) {
      const { chapter } = ownedChapter(workspace, workId, chapterId);
      const stored = await blobs.put(body, { contentType: 'text/plain; charset=utf-8' });
      const id = randomUUID();
      const now = Date.now();
      transaction(() => {
        run(`INSERT INTO writing_chapter_versions
          (id,chapter_id,parent_version_id,base_canon_revision,body_blob_key,content_hash,char_count,status,review_json,context_manifest_json,model_id,created_at)
          VALUES (?,?,?,?,?,?,?,'draft',?,?,?,?)`,
        id, chapter.id, chapter.active_version_id ?? null, baseCanonRevision, stored.key, sha256(body), body.length,
        review ? JSON.stringify(review) : null, contextManifest ? JSON.stringify(contextManifest) : null, modelId, now);
      });
      return toVersion(get('SELECT * FROM writing_chapter_versions WHERE id=?', id));
    },

    rejectVersion(workspace, workId, chapterId, versionId) {
      const { chapter } = ownedChapter(workspace, workId, chapterId);
      const version = get('SELECT * FROM writing_chapter_versions WHERE id=? AND chapter_id=?', versionId, chapter.id);
      if (!version) throw new AppError(404, '找不到该章节版本。');
      if (version.status === 'committed') throw new AppError(409, '已提交的正史版本不能拒绝，请创建新版本回改。');
      run("UPDATE writing_chapter_versions SET status='rejected' WHERE id=?", version.id);
      return toVersion(get('SELECT * FROM writing_chapter_versions WHERE id=?', version.id));
    },

    async commitVersion(workspace, workId, chapterId, versionId, { expectedActiveVersionId, editedBody, summary, canonChanged = true } = {}) {
      const { work, chapter } = ownedChapter(workspace, workId, chapterId);
      const target = get('SELECT * FROM writing_chapter_versions WHERE id=? AND chapter_id=?', versionId, chapter.id);
      if (!target) throw new AppError(404, '找不到要提交的版本。');
      if (target.status === 'rejected') throw new AppError(409, '已拒绝的草稿不能提交。');

      const editedStored = editedBody !== undefined
        ? await blobs.put(editedBody, { contentType: 'text/plain; charset=utf-8' })
        : null;
      const now = Date.now();
      let committedId = target.id;
      let affectedChapters = [];

      transaction(() => {
        const freshWork = get('SELECT * FROM writing_works WHERE id=?', work.id);
        const freshChapter = get('SELECT * FROM writing_chapters WHERE id=?', chapter.id);
        if (expectedActiveVersionId !== undefined && (freshChapter.active_version_id ?? null) !== expectedActiveVersionId) {
          throw new AppError(409, '该章节已被其他操作更新，请刷新后重新确认提交。');
        }

        if (editedStored) {
          committedId = randomUUID();
          run(`INSERT INTO writing_chapter_versions
            (id,chapter_id,parent_version_id,base_canon_revision,body_blob_key,content_hash,char_count,status,review_json,context_manifest_json,model_id,created_at)
            VALUES (?,?,?,?,?,?,?,'committed',?,?,?,?)`,
          committedId, chapter.id, target.id, freshWork.canon_revision, editedStored.key, sha256(editedBody), editedBody.length,
          target.review_json, target.context_manifest_json, target.model_id, now);
        } else {
          run("UPDATE writing_chapter_versions SET status='committed' WHERE id=?", target.id);
        }

        const nextSummary = summary !== undefined
          ? summary
          : (freshChapter.summary || (target.review_json ? (JSON.parse(target.review_json).summary || '') : ''));

        run(`UPDATE writing_chapters
          SET active_version_id=?,summary=?,needs_review=0,review_reason=NULL,updated_at=?
          WHERE id=?`, committedId, nextSummary, now, chapter.id);

        // If editing an earlier chapter when later committed chapters exist, flag them for review
        // and advance the dirty waterline so future generation is aware of timeline changes.
        if (canonChanged) {
          const downstream = all(`SELECT id,ordinal,title FROM writing_chapters
            WHERE work_id=? AND ordinal > ? AND active_version_id IS NOT NULL ORDER BY ordinal`,
          work.id, freshChapter.ordinal);
          if (downstream.length) {
            const reason = `前序第 ${freshChapter.ordinal} 章《${freshChapter.title}》已回改，请复核连续性。`;
            run(`UPDATE writing_chapters SET needs_review=1,review_reason=?,updated_at=?
              WHERE work_id=? AND ordinal > ? AND active_version_id IS NOT NULL`,
            reason, now, work.id, freshChapter.ordinal);
            affectedChapters = downstream.map(row => ({ id: row.id, ordinal: row.ordinal, title: row.title }));
          }
        }

        // Recompute dirty_from_chapter from remaining needs_review chapters.
        const nextDirty = get(`SELECT MIN(ordinal) AS min_ord FROM writing_chapters
          WHERE work_id=? AND needs_review=1`, work.id)?.min_ord ?? null;
        run(`UPDATE writing_works
          SET canon_revision=canon_revision+?,dirty_from_chapter=?,updated_at=?
          WHERE id=?`, canonChanged ? 1 : 0, nextDirty, now, work.id);
      });

      return {
        work: this.getWork(workspace, work.id),
        chapter: await this.getChapter(workspace, work.id, chapter.id),
        committedVersionId: committedId,
        affectedChapters,
      };
    },
  };
}
