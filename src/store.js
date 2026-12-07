import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { actors, skills } from './seed.js';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'AppError';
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
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL,
      workspace TEXT UNIQUE NOT NULL, role TEXT NOT NULL DEFAULT 'member',
      disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS auth_sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS published_skills (
      id TEXT PRIMARY KEY, project TEXT NOT NULL, workspace TEXT NOT NULL,
      skill_id TEXT NOT NULL, version TEXT NOT NULL, body TEXT NOT NULL,
      UNIQUE(project,workspace,skill_id)
    );
    CREATE TABLE IF NOT EXISTS published_skill_modes (
      user_id TEXT NOT NULL REFERENCES users(id),
      publication TEXT NOT NULL REFERENCES published_skills(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK(mode IN ('off','manual','auto')),
      PRIMARY KEY(user_id,publication)
    );
    CREATE TABLE IF NOT EXISTS disabled_skills (
      project TEXT NOT NULL, workspace TEXT NOT NULL, skill_id TEXT NOT NULL,
      PRIMARY KEY(project,workspace,skill_id)
    );
    CREATE TABLE IF NOT EXISTS publication_requests (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, actor TEXT NOT NULL, skill_id TEXT NOT NULL,
      version INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','published','rejected')),
      reason TEXT, decided_by TEXT, decided_at INTEGER, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS novel_session_documents (
      workspace TEXT NOT NULL, actor TEXT NOT NULL, session TEXT NOT NULL, document_id TEXT NOT NULL,
      position INTEGER NOT NULL, PRIMARY KEY(workspace, actor, session, document_id)
    );
    CREATE TABLE IF NOT EXISTS model_catalog (
      project TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, position INTEGER NOT NULL,
      PRIMARY KEY(project,id)
    );
    CREATE TABLE IF NOT EXISTS model_credentials (
      workspace TEXT NOT NULL, provider TEXT NOT NULL, ciphertext TEXT NOT NULL, updated_at INTEGER NOT NULL,
      validated_at INTEGER, validated_model TEXT,
      PRIMARY KEY(workspace,provider)
    );
    CREATE TABLE IF NOT EXISTS project_models (
      workspace TEXT NOT NULL, project TEXT NOT NULL, model TEXT NOT NULL, PRIMARY KEY(workspace,project)
    );
    CREATE TABLE IF NOT EXISTS chat_sessions (
      workspace TEXT NOT NULL, actor TEXT NOT NULL, project TEXT NOT NULL, id TEXT NOT NULL,
      name TEXT NOT NULL, model TEXT, PRIMARY KEY(workspace,actor,project,id)
    );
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
  transaction(() => {
    const columns = new Set(all('PRAGMA table_info(model_credentials)').map(column => column.name));
    if (!columns.has('validated_at')) run('ALTER TABLE model_credentials ADD COLUMN validated_at INTEGER');
    if (!columns.has('validated_model')) run('ALTER TABLE model_credentials ADD COLUMN validated_model TEXT');
    const userColumns = new Set(all('PRAGMA table_info(users)').map(column => column.name));
    if (!userColumns.has('role')) run("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'");
    if (!userColumns.has('disabled')) run('ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0');
  });
  const decode = row => row && { ...JSON.parse(row.body), id: row.id, owner: row.owner, version: row.version };
  function insertVersion(workspace, id, version, body) {
    run('INSERT INTO versions VALUES (?,?,?,?)', workspace, id, version, JSON.stringify(body));
  }
  function getSkill(workspace, actor, id) {
    const row = get(`SELECT h.id,h.owner,h.version,v.body FROM heads h
      JOIN versions v USING(workspace,id,version)
      WHERE h.workspace=? AND h.id=? AND (h.owner IS NULL OR h.owner=?)
      AND NOT EXISTS (SELECT 1 FROM disabled_skills d
        WHERE d.project='brand' AND d.workspace=h.workspace AND d.skill_id=h.id)`, workspace, id, actor);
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
  function createWorkspace() {
    const workspace = randomUUID();
    run('INSERT INTO workspaces VALUES (?,?)', workspace, 'lin');
    for (const { id: key, ...body } of skills) {
      run('INSERT INTO heads VALUES (?,?,NULL,1)', workspace, key);
      insertVersion(workspace, key, 1, body);
    }
    return workspace;
  }
  function adoptAccountWorkspace(workspace, owner) {
    const { actor: primary } = get('SELECT actor FROM workspaces WHERE id=?', workspace);
    if (primary === owner) return;
    // Keep the last-used conversation as "main"; give other legacy histories their own sessions.
    const legacySessions = new Map();
    for (const { actor, project } of all(`SELECT DISTINCT actor,project FROM chat_sessions
      WHERE workspace=? AND id='main' AND actor<>?`, workspace, primary)) {
      const id = randomUUID();
      legacySessions.set(actor + ':' + project, id);
      run(`UPDATE chat_sessions SET id=?,name='历史会话' WHERE workspace=? AND actor=? AND project=? AND id='main'`,
        id, workspace, actor, project);
    }
    for (const row of all('SELECT rowid,actor,turn FROM chats WHERE workspace=? AND actor<>? ORDER BY rowid', workspace, primary)) {
      const turn = JSON.parse(row.turn);
      if (turn.sessionId && turn.sessionId !== 'main') continue;
      const project = turn.product === 'novel' ? 'novel' : 'brand';
      const key = row.actor + ':' + project;
      if (!legacySessions.has(key)) {
        const id = randomUUID();
        legacySessions.set(key, id);
        run('INSERT INTO chat_sessions VALUES (?,?,?,?,?,NULL)', workspace, row.actor, project, id, '历史会话');
      }
      run('UPDATE chats SET turn=? WHERE rowid=?', JSON.stringify({ ...turn, sessionId: legacySessions.get(key) }), row.rowid);
    }
    run('UPDATE chats SET actor=? WHERE workspace=?', owner, workspace);
    run('UPDATE chat_sessions SET actor=? WHERE workspace=?', owner, workspace);
    run('UPDATE heads SET owner=? WHERE workspace=? AND owner IS NOT NULL', owner, workspace);
    run('UPDATE proposals SET actor=? WHERE workspace=?', owner, workspace);
    const tokens = new Set();
    for (const row of all('SELECT rowid,token FROM jobs WHERE workspace=? ORDER BY actor=? DESC,rowid', workspace, primary)) {
      const token = tokens.has(row.token) ? 'legacy-' + randomUUID() : row.token;
      tokens.add(token);
      run('UPDATE jobs SET actor=?,token=? WHERE rowid=?', owner, token, row.rowid);
    }
    run('UPDATE workspaces SET actor=? WHERE id=?', owner, workspace);
  }
  function publishSkill(project, workspace, source) {
    if (get('SELECT 1 FROM disabled_skills WHERE project=? AND workspace=? AND skill_id=?', project, workspace, source.id)) {
      throw new AppError(409, '请先恢复这个 Skill。');
    }
    run(`INSERT INTO published_skills(id,project,workspace,skill_id,version,body) VALUES (?,?,?,?,?,?)
      ON CONFLICT(project,workspace,skill_id) DO UPDATE SET version=excluded.version,body=excluded.body`,
      randomUUID(), project, workspace, source.id, String(source.version), JSON.stringify(source.body));
  }
  const isGuestWorkspace = id => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) && Boolean(
    get('SELECT id FROM workspaces WHERE id=? AND NOT EXISTS(SELECT 1 FROM users WHERE users.workspace=workspaces.id)', id)
  );
  return {
    close: () => database.close(),
    ensureWorkspace(id) {
      return isGuestWorkspace(id) ? id : transaction(createWorkspace);
    },
    isGuestWorkspace,
    createUser(username, passwordHash, legacyWorkspace, role = 'member') {
      return transaction(() => {
        if (get('SELECT 1 FROM users WHERE username=?', username)) throw new AppError(409, '用户名已被使用。');
        const workspace = isGuestWorkspace(legacyWorkspace) ? legacyWorkspace : createWorkspace();
        const id = randomUUID();
        run('INSERT INTO users(id,username,password_hash,workspace,role) VALUES (?,?,?,?,?)', id, username, passwordHash, workspace, role);
        return { id, username, workspace };
      });
    },
    userByName(username) {
      return get('SELECT id,username,workspace,role,disabled,password_hash AS passwordHash FROM users WHERE username=?', username);
    },
    addAuthSession(token, userId, expiresAt) {
      transaction(() => {
        run('DELETE FROM auth_sessions WHERE expires_at<=?', Date.now());
        run('INSERT INTO auth_sessions VALUES (?,?,?)', token, userId, expiresAt);
      });
    },
    userForSession(token) {
      return get(`SELECT users.id,username,workspace,role FROM auth_sessions JOIN users ON users.id=auth_sessions.user_id
        WHERE token_hash=? AND expires_at>? AND disabled=0`, token, Date.now());
    },
    revokeAuthSession(token) {
      run('DELETE FROM auth_sessions WHERE token_hash=?', token);
    },
    syncCatalog(projects) {
      transaction(() => {
        run('DELETE FROM model_catalog');
        for (const [project, config] of Object.entries(projects)) {
          for (const [position, model] of config.models.entries()) {
            run('INSERT INTO model_catalog VALUES (?,?,?,?)', project, model.key, JSON.stringify(model), position);
          }
        }
      });
    },
    catalogModels(project) {
      return all('SELECT body FROM model_catalog WHERE project=? ORDER BY position', project).map(row => JSON.parse(row.body));
    },
    credentialStatus(workspace) {
      return all(`SELECT provider,updated_at AS updatedAt,validated_at AS validatedAt,validated_model AS validatedModel
        FROM model_credentials WHERE workspace=?`, workspace);
    },
    credential(workspace, provider) {
      return get('SELECT ciphertext FROM model_credentials WHERE workspace=? AND provider=?', workspace, provider)?.ciphertext;
    },
    saveCredential(workspace, provider, ciphertext, previous, verification) {
      if (ciphertext === null) {
        run('DELETE FROM model_credentials WHERE workspace=? AND provider=?', workspace, provider);
        return;
      }
      transaction(() => {
        const current = get('SELECT ciphertext FROM model_credentials WHERE workspace=? AND provider=?', workspace, provider);
        if (current?.ciphertext !== previous) throw new AppError(409, 'API Key 已在另一处修改，请刷新后重试。');
        run(`INSERT INTO model_credentials(workspace,provider,ciphertext,updated_at,validated_at,validated_model)
          VALUES (?,?,?,?,?,?) ON CONFLICT(workspace,provider) DO UPDATE SET ciphertext=excluded.ciphertext,
          updated_at=excluded.updated_at,validated_at=excluded.validated_at,validated_model=excluded.validated_model`,
        workspace, provider, ciphertext, Date.now(), verification.checkedAt, verification.model);
      });
    },
    markCredentialVerified(workspace, provider, ciphertext, verification) {
      const result = run(`UPDATE model_credentials SET validated_at=?,validated_model=?
        WHERE workspace=? AND provider=? AND ciphertext=?`, verification.checkedAt, verification.model, workspace, provider, ciphertext);
      if (!result.changes) throw new AppError(409, 'API Key 已在另一处修改，请刷新后重试。');
    },
    accountActor(user) {
      if (get('SELECT actor FROM workspaces WHERE id=?', user.workspace).actor !== user.id) {
        transaction(() => adoptAccountWorkspace(user.workspace, user.id));
      }
      return { id: user.id, name: user.username, role: 'admin' };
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
    listSkills(workspace, actor, includeDisabled = false) {
      return all(`SELECT h.id,h.owner,h.version,v.body,d.skill_id IS NOT NULL AS disabled
        FROM heads h JOIN versions v USING(workspace,id,version)
        LEFT JOIN disabled_skills d ON d.project='brand' AND d.workspace=h.workspace AND d.skill_id=h.id
        WHERE h.workspace=? AND (h.owner IS NULL OR h.owner=?) AND (? OR d.skill_id IS NULL)
        ORDER BY h.owner IS NOT NULL,h.rowid`, workspace, actor, Number(includeDisabled))
        .map(row => ({ ...decode(row), disabled: row.disabled }));
    },
    getSkill,
    publishedSkills(userId, project = null) {
      return all(`SELECT p.id,p.project,p.skill_id AS sourceId,p.version,p.body,p.workspace,
        COALESCE(m.mode,'manual') AS mode,d.skill_id IS NOT NULL AS disabled
        FROM published_skills p
        LEFT JOIN published_skill_modes m ON m.publication=p.id AND m.user_id=?
        LEFT JOIN disabled_skills d ON d.project=p.project AND d.workspace=p.workspace AND d.skill_id=p.skill_id
        WHERE (? IS NULL OR p.project=?) ORDER BY p.rowid DESC`, userId, project, project)
        .map(({ body, ...row }) => ({ ...JSON.parse(body), ...row }));
    },
    setPublishedSkillMode(userId, id, mode) {
      const result = run(`INSERT INTO published_skill_modes(user_id,publication,mode)
        SELECT ?,id,? FROM published_skills WHERE id=?
        ON CONFLICT(user_id,publication) DO UPDATE SET mode=excluded.mode`, userId, mode, id);
      if (!result.changes) throw new AppError(404, '找不到共享 Skill。');
    },
    brandSkillSource(workspace, id) {
      const row = get(`SELECT h.version,v.body FROM heads h JOIN users u ON u.workspace=h.workspace
        JOIN versions v ON v.workspace=h.workspace AND v.id=h.id AND v.version=h.version
        WHERE h.workspace=? AND h.id=?`, workspace, id);
      if (!row) throw new AppError(404, '找不到 Skill。');
      const { name, description, instructions, ranking, tools } = JSON.parse(row.body);
      return { id, version: row.version, body: { name, description, instructions, ranking, tools } };
    },
    publishSkill,
    unpublishSkill(id) {
      if (!run('DELETE FROM published_skills WHERE id=?', id).changes) throw new AppError(404, '找不到共享 Skill。');
    },
    requestPublication(workspace, actor, id) {
      return transaction(() => {
        const skill = getSkill(workspace, actor, id);
        if (skill.owner !== actor) throw new AppError(403, '只有自己的私有 Skill 可以申请发布。');
        if (get("SELECT 1 FROM publication_requests WHERE workspace=? AND skill_id=? AND status='pending'", workspace, id)) {
          throw new AppError(409, '这个 Skill 已有待审核的申请。');
        }
        const request = { id: randomUUID(), version: skill.version, status: 'pending', createdAt: Date.now() };
        run('INSERT INTO publication_requests(id,workspace,actor,skill_id,version,status,created_at) VALUES (?,?,?,?,?,?,?)',
          request.id, workspace, actor, id, skill.version, 'pending', request.createdAt);
        return request;
      });
    },
    pendingPublications() {
      return all(`SELECT r.id,r.workspace,r.skill_id AS skillId,r.version,r.created_at AS createdAt,u.username,v.body
        FROM publication_requests r
        JOIN users u ON u.id=r.actor
        JOIN versions v ON v.workspace=r.workspace AND v.id=r.skill_id AND v.version=r.version
        WHERE r.status='pending' ORDER BY r.created_at,r.rowid`).map(({ body, ...row }) => {
          const { name, description, instructions, ranking } = JSON.parse(body);
          return { ...row, name, description, instructions, ranking };
        });
    },
    decidePublication(id, admin, approve, reason = null) {
      return transaction(() => {
        const request = get('SELECT workspace,skill_id,version,status FROM publication_requests WHERE id=?', id);
        if (!request) throw new AppError(404, '找不到发布申请。');
        if (request.status !== 'pending') throw new AppError(409, '该申请已处理。');
        if (approve) {
          // Publish the version the admin reviewed, not whatever the owner has saved since.
          const version = get('SELECT body FROM versions WHERE workspace=? AND id=? AND version=?',
            request.workspace, request.skill_id, request.version);
          if (!version) throw new AppError(409, '申请发布的版本已不存在。');
          const { name, description, instructions, ranking, tools } = JSON.parse(version.body);
          publishSkill('brand', request.workspace,
            { id: request.skill_id, version: request.version, body: { name, description, instructions, ranking, tools } });
        }
        run('UPDATE publication_requests SET status=?,reason=?,decided_by=?,decided_at=? WHERE id=?',
          approve ? 'published' : 'rejected', reason, admin, Date.now(), id);
      });
    },
    // Latest request per skill, so an owner can see whether theirs is awaiting review or was sent back.
    publicationRequests(workspace, actor) {
      return all(`SELECT skill_id AS skillId,version,status,reason FROM publication_requests r
        WHERE workspace=? AND actor=? AND id=(SELECT id FROM publication_requests
          WHERE workspace=r.workspace AND skill_id=r.skill_id ORDER BY created_at DESC,rowid DESC LIMIT 1)`, workspace, actor);
    },
    adminUsers() {
      return all('SELECT id,username,role,disabled FROM users ORDER BY username');
    },
    setUserDisabled(id, disabled) {
      transaction(() => {
        const user = get('SELECT role FROM users WHERE id=?', id);
        if (!user) throw new AppError(404, '找不到用户。');
        if (user.role === 'admin') throw new AppError(403, '系统管理员账号不可在此停用。');
        run('UPDATE users SET disabled=? WHERE id=?', Number(disabled), id);
        if (disabled) run('DELETE FROM auth_sessions WHERE user_id=?', id);
      });
    },
    adminSkills() {
      return all(`SELECT h.id,h.workspace,h.version,h.owner,v.body,u.username,
        d.skill_id IS NOT NULL AS disabled
        FROM heads h JOIN users u ON u.workspace=h.workspace JOIN versions v USING(workspace,id,version)
        LEFT JOIN disabled_skills d ON d.project='brand' AND d.workspace=h.workspace AND d.skill_id=h.id
        ORDER BY u.username,h.rowid`).map(({ body, ...row }) => {
        const { name, description, instructions } = JSON.parse(body);
        return { ...row, project: 'brand', name, description, instructions };
      });
    },
    disabledNovelSkills() {
      return all("SELECT skill_id FROM disabled_skills WHERE project='novel' AND workspace=''").map(row => row.skill_id);
    },
    setSkillDisabled(project, workspace, id, disabled) {
      if (project === 'brand' && !get('SELECT 1 FROM heads JOIN users USING(workspace) WHERE workspace=? AND heads.id=?', workspace, id)) {
        throw new AppError(404, '找不到 Skill。');
      }
      if (disabled) run('INSERT OR IGNORE INTO disabled_skills VALUES (?,?,?)', project, workspace, id);
      else run('DELETE FROM disabled_skills WHERE project=? AND workspace=? AND skill_id=?', project, workspace, id);
    },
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
      return all('SELECT id,actor,body FROM proposals WHERE workspace=? AND (? OR actor=?) ORDER BY rowid DESC',
        workspace, actor.role === 'admin' ? 1 : 0, actor.id).map(row => ({ id: row.id, actor: row.actor, ...JSON.parse(row.body) }));
    },
    publish(workspace, actor, id) {
      if (actor.role !== 'admin') throw new AppError(403, '共享版本需要管理员发布。');
      return transaction(() => {
        const row = get('SELECT body FROM proposals WHERE workspace=? AND id=?', workspace, id);
        if (!row) throw new AppError(404, '找不到发布草案。');
        const proposal = JSON.parse(row.body);
        if (proposal.status !== 'pending') throw new AppError(409, '该草案已处理。');
        const skill = getSkill(workspace, actor.id, proposal.targetId);
        const updated = writeVersion(workspace, actor.id, skill, proposal.baseVersion, proposal.changes);
        run('UPDATE proposals SET body=? WHERE workspace=? AND id=?', JSON.stringify({ ...proposal, status: 'published', version: updated.version }), workspace, id);
        return updated;
      });
    },
    projectModel(workspace, project) {
      return get('SELECT model FROM project_models WHERE workspace=? AND project=?', workspace, project)?.model ?? null;
    },
    setProjectModel(workspace, project, model) {
      if (model === null) run('DELETE FROM project_models WHERE workspace=? AND project=?', workspace, project);
      else run(`INSERT INTO project_models VALUES (?,?,?)
        ON CONFLICT(workspace,project) DO UPDATE SET model=excluded.model`, workspace, project, model);
    },
    sessions(workspace, actor, project) {
      const rows = all('SELECT id,name,model FROM chat_sessions WHERE workspace=? AND actor=? AND project=? ORDER BY rowid', workspace, actor, project);
      const main = rows.find(row => row.id === 'main') ?? { id: 'main', name: '默认会话', model: null };
      return [main, ...rows.filter(row => row.id !== 'main')];
    },
    addSession(workspace, actor, project, name) {
      const session = { id: randomUUID(), name, model: null };
      run('INSERT INTO chat_sessions VALUES (?,?,?,?,?,NULL)', workspace, actor, project, session.id, name);
      return session;
    },
    sessionDocuments(workspace, actor, session) {
      return all(`SELECT document_id AS documentId FROM novel_session_documents
        WHERE workspace=? AND actor=? AND session=? ORDER BY position`, workspace, actor, session)
        .map(row => row.documentId);
    },
    setSessionDocuments(workspace, actor, session, documentIds) {
      transaction(() => {
        run('DELETE FROM novel_session_documents WHERE workspace=? AND actor=? AND session=?', workspace, actor, session);
        documentIds.forEach((documentId, position) =>
          run('INSERT INTO novel_session_documents VALUES (?,?,?,?,?)', workspace, actor, session, documentId, position));
      });
    },
    setSessionModel(workspace, actor, project, session, model) {
      run(`INSERT INTO chat_sessions VALUES (?,?,?,?,?,?)
        ON CONFLICT(workspace,actor,project,id) DO UPDATE SET model=excluded.model`, workspace, actor, project, session.id, session.name, model);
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
