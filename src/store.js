import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { actors, skills } from './seed.js';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createStore(path = ':memory:') {
  const database = new DatabaseSync(path);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS workspaces(id TEXT PRIMARY KEY, actor TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS heads(workspace TEXT, id TEXT, owner TEXT, version INTEGER NOT NULL, PRIMARY KEY(workspace,id));
    CREATE TABLE IF NOT EXISTS versions(workspace TEXT, id TEXT, version INTEGER, body TEXT, PRIMARY KEY(workspace,id,version));
    CREATE TABLE IF NOT EXISTS proposals(workspace TEXT, id TEXT, actor TEXT, body TEXT, PRIMARY KEY(workspace,id));
    CREATE TABLE IF NOT EXISTS chats(workspace TEXT, actor TEXT, id TEXT, turn TEXT, PRIMARY KEY(workspace,actor,id));
    CREATE TABLE IF NOT EXISTS jobs(workspace TEXT, actor TEXT, token TEXT, id TEXT, body TEXT, PRIMARY KEY(workspace,actor,token));
    CREATE TABLE IF NOT EXISTS live_runs(workspace TEXT, started_at INTEGER);
    CREATE INDEX IF NOT EXISTS live_runs_started ON live_runs(started_at);
  `);
  const run = (sql, ...args) => database.prepare(sql).run(...args);
  const get = (sql, ...args) => database.prepare(sql).get(...args);
  const all = (sql, ...args) => database.prepare(sql).all(...args);
  function transaction(action) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      database.exec('COMMIT');
      return result;
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  const decode = row => row && { ...JSON.parse(row.body), id: row.id, owner: row.owner, version: row.version };
  function insertVersion(workspace, id, version, body) {
    run('INSERT INTO versions VALUES (?,?,?,?)', workspace, id, version, JSON.stringify(body));
  }
  function getSkill(workspace, actor, id) {
    const row = get(`SELECT h.id,h.owner,h.version,v.body FROM heads h
      JOIN versions v USING(workspace,id,version)
      WHERE h.workspace=? AND h.id=? AND (h.owner IS NULL OR h.owner=?)`, workspace, id, actor);
    if (!row) throw new AppError(404, '找不到可用的 Skill。');
    return decode(row);
  }
  function writeVersion(workspace, actor, skill, baseVersion, changes) {
    const version = baseVersion + 1;
    if (skill.version !== baseVersion) throw new AppError(409, `版本已变为 v${skill.version}，请重新加载。`);
    run('UPDATE heads SET version=? WHERE workspace=? AND id=?', version, workspace, skill.id);
    const { id, owner, version: previousVersion, ...body } = skill;
    insertVersion(workspace, id, version, { ...body, ...changes, changedBy: actor });
    return getSkill(workspace, actor, id);
  }
  function copySkill(workspace, actor, skill, changes = {}) {
    const { id, owner, version, ...body } = skill;
    const privateId = randomUUID();
    run('INSERT INTO heads VALUES (?,?,?,1)', workspace, privateId, actor);
    insertVersion(workspace, privateId, 1, { ...body, ...changes, name: `${body.name} · 私有`, forkedFrom: { id, version } });
    return getSkill(workspace, actor, privateId);
  }
  return {
    close: () => database.close(),
    ensureWorkspace(id) {
      if (typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && get('SELECT id FROM workspaces WHERE id=?', id)) return id;
      const workspace = randomUUID();
      return transaction(() => {
        run('INSERT INTO workspaces VALUES (?,?)', workspace, 'lin');
        for (const { id: key, ...body } of skills) {
          run('INSERT INTO heads VALUES (?,?,NULL,1)', workspace, key);
          insertVersion(workspace, key, 1, body);
        }
        return workspace;
      });
    },
    actor(workspace) {
      return actors[get('SELECT actor FROM workspaces WHERE id=?', workspace).actor];
    },
    reserveLiveRun(workspace, now = Date.now()) {
      return transaction(() => {
        const dayAgo = now - 86400000;
        run('DELETE FROM live_runs WHERE started_at<=?', dayAgo);
        const total = get('SELECT count(*) AS n FROM live_runs').n;
        const recent = get('SELECT count(*) AS n FROM live_runs WHERE workspace=? AND started_at>?', workspace, now - 600000).n;
        if (total >= 120 || recent >= 12) throw new AppError(429, '公开演示达到模型调用限额，请稍后再试。');
        run('INSERT INTO live_runs VALUES (?,?)', workspace, now);
      });
    },
    switchActor(workspace, id) {
      if (!Object.hasOwn(actors, id)) throw new AppError(400, '未知演示身份。');
      run('UPDATE workspaces SET actor=? WHERE id=?', id, workspace);
    },
    listSkills(workspace, actor) {
      return all(`SELECT h.id,h.owner,h.version,v.body FROM heads h JOIN versions v USING(workspace,id,version)
        WHERE h.workspace=? AND (h.owner IS NULL OR h.owner=?) ORDER BY h.owner IS NOT NULL,h.rowid`, workspace, actor).map(decode);
    },
    getSkill,
    privateCopy(workspace, actor, id) {
      return transaction(() => {
        const skill = getSkill(workspace, actor, id);
        if (skill.owner) throw new AppError(400, '请选择共享 Skill。');
        return copySkill(workspace, actor, skill);
      });
    },
    editPrivate(workspace, actor, id, baseVersion, changes) {
      return transaction(() => {
        const skill = getSkill(workspace, actor, id);
        if (skill.owner !== actor) throw new AppError(403, '共享 Skill 通过发布流程更新。');
        return writeVersion(workspace, actor, skill, baseVersion, changes);
      });
    },
    saveDraft(workspace, actor, id, baseVersion, changes, sourceTurnId) {
      return transaction(() => {
        const skill = getSkill(workspace, actor, id);
        const row = get('SELECT turn FROM chats WHERE workspace=? AND actor=? AND id=?', workspace, actor, sourceTurnId);
        const draft = row && JSON.parse(row.turn).draft;
        if (!draft || draft.skillId !== id || draft.baseVersion !== baseVersion) throw new AppError(400, '找不到与此版本匹配的对话草稿。');
        if (skill.version !== baseVersion) throw new AppError(409, '草稿依据的版本已变化。');
        return skill.owner ? writeVersion(workspace, actor, skill, baseVersion, { ...changes, sourceTurnId })
          : copySkill(workspace, actor, skill, { ...changes, sourceTurnId });
      });
    },
    propose(workspace, actor, skill, changes, sourceTurnId = skill.sourceTurnId ?? null) {
      return transaction(() => {
        const id = randomUUID();
        const target = skill.forkedFrom || { id: skill.id, version: skill.version };
        const prior = get('SELECT body FROM versions WHERE workspace=? AND id=? AND version=?', workspace, target.id, target.version);
        const original = JSON.parse(prior.body);
        const before = Object.fromEntries(Object.keys(changes).map(key => [key, original[key]]));
        const body = { targetId: target.id, baseVersion: target.version, before, changes, sourceTurnId, status: 'pending' };
        run('INSERT INTO proposals VALUES (?,?,?,?)', workspace, id, actor, JSON.stringify(body));
        return { id, ...body };
      });
    },
    proposals(workspace, actor) {
      return all('SELECT id,actor,body FROM proposals WHERE workspace=? AND (?=\'admin\' OR actor=?) ORDER BY rowid DESC',
        workspace, actor, actor).map(row => ({ id: row.id, actor: row.actor, ...JSON.parse(row.body) }));
    },
    publish(workspace, actor, id) {
      if (actor !== 'admin') throw new AppError(403, '共享版本需要管理员发布。');
      return transaction(() => {
        const row = get('SELECT body FROM proposals WHERE workspace=? AND id=?', workspace, id);
        if (!row) throw new AppError(404, '找不到发布草案。');
        const proposal = JSON.parse(row.body);
        if (proposal.status !== 'pending') throw new AppError(409, '该草案已处理。');
        const skill = getSkill(workspace, actor, proposal.targetId);
        const updated = writeVersion(workspace, actor, skill, proposal.baseVersion, proposal.changes);
        run('UPDATE proposals SET body=? WHERE workspace=? AND id=?', JSON.stringify({ ...proposal, status: 'published', version: updated.version }), workspace, id);
        return updated;
      });
    },
    addTurn(workspace, actor, turn) {
      run('INSERT INTO chats VALUES (?,?,?,?)', workspace, actor, turn.id, JSON.stringify(turn));
    },
    turns(workspace, actor) {
      return all('SELECT turn FROM chats WHERE workspace=? AND actor=? ORDER BY rowid', workspace, actor).map(row => JSON.parse(row.turn));
    },
    job(workspace, actor, token, body) {
      return transaction(() => {
        const encoded = JSON.stringify(body);
        const previous = get('SELECT id,body FROM jobs WHERE workspace=? AND actor=? AND token=?', workspace, actor, token);
        if (previous && previous.body !== encoded) throw new AppError(409, '同一个幂等键已用于另一份配置。');
        const id = previous?.id || randomUUID();
        if (!previous) run('INSERT INTO jobs VALUES (?,?,?,?,?)', workspace, actor, token, id, encoded);
        return { id, status: 'accepted', config: body };
      });
    },
    getJob(workspace, actor, id) {
      const row = get('SELECT body FROM jobs WHERE workspace=? AND actor=? AND id=?', workspace, actor, id);
      if (!row) throw new AppError(404, '找不到任务。');
      return { id, status: 'accepted', config: JSON.parse(row.body) };
    },
  };
}
