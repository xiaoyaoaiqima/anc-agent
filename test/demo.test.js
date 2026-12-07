import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';
import { createRag } from '../src/rag.js';
import { parsePdf } from '../src/pdf.js';

test('real PDF extraction and vector RAG with version and product filters', async t => {
  const rag = createRag();
  t.after(() => rag.close());
  const pdf = await readFile(new URL('../fixtures/daily-spec-v2.pdf', import.meta.url));
  const parsed = await parsePdf(pdf);
  assert.equal(parsed.pageCount, 2);
  assert.match(parsed.pages[0].text, /独立小袋/);
  const hits = await rag.search('通勤时怎么随身带', 'daily', 'first');
  const valid = hits.find(doc => doc.id === 'A-01');
  assert.ok(valid?.channels.includes('向量召回'));
  assert.equal(valid.page, 1);
  assert.equal(valid.keyword, 0);
  assert.ok(!hits.some(doc => ['A-00', 'B-01'].includes(doc.id)));
  const updatedPdf = await readFile(new URL('../fixtures/daily-travel-update.pdf', import.meta.url));
  const changed = await rag.ingestPdf('first', { key: 'daily-spec', title: '出行收纳指南', product: 'daily', pdf: updatedPdf });
  assert.equal(changed.version, 3);
  assert.equal(changed.pages, 1);
  const scoped = await rag.search('拉链防潮怎么收纳', 'daily', 'first');
  assert.ok(scoped.some(doc => doc.id === changed.evidenceKey && doc.text.includes('防潮收纳包')));
  assert.ok(!scoped.some(doc => doc.id === 'A-01' || doc.id === 'A-00'));
  assert.ok((await rag.documents('second')).some(doc => doc.evidenceKey === 'A-01' && doc.version === 2));
  assert.ok(!(await rag.documents('second')).some(doc => doc.evidenceKey === changed.evidenceKey));
  assert.match((await rag.documentPage('first', 'daily', 'daily-spec', 1)).text, /防潮收纳包/);
  assert.match((await rag.documentPage('second', 'daily', 'daily-spec', 1)).text, /独立小袋/);
  await assert.rejects(rag.documentPage('first', 'daily', 'daily-spec', 2), { status: 404 });
  assert.equal((await rag.ingestPdf('first', { key: 'daily-spec', title: '出行收纳指南', product: 'daily', pdf: updatedPdf })).unchanged, true);
});

test('live model quota is enforced separately for each demo workspace', t => {
  const store = createStore();
  t.after(() => store.close());
  const first = store.ensureWorkspace();
  const second = store.ensureWorkspace();
  const now = Date.now();
  for (let request = 0; request < 12; request++) store.reserveLiveRun(first, now);
  assert.throws(() => store.reserveLiveRun(first, now), { status: 429 });
  store.reserveLiveRun(second, now);
  store.reserveLiveRun(first, now + 600001);
});

test('Pi demo, Skill lifecycle, workspace boundaries, and idempotent handoff', async t => {
  const store = createStore();
  const rag = createRag();
  const server = createApp({ store, rag }).listen(0);
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    rag.close();
  });
  const home = 'http://127.0.0.1:' + server.address().port;
  function client() {
    let cookie;
    return async (path, method = 'GET', data, expected = 200, headers = {}) => {
      const response = await fetch(home + '/api' + path, {
        method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers,
          ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
        body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
      });
      const created = response.headers.get('set-cookie');
      if (created) cookie = created.split(';')[0];
      const body = await response.json();
      assert.equal(response.status, expected, JSON.stringify(body));
      return body;
    };
  }
  const api = client();
  const outsider = client();
  assert.equal((await api('/state')).actor.id, 'lin');
  assert.equal((await outsider('/state')).proposals.length, 0);
  const match = await api('/chat', 'POST', { message: '请给常备款找通勤达人' });
  assert.equal(match.skill.id, 'creator-match');
  assert.deepEqual(match.trace.map(item => item.name), ['brand_search', 'find_creators']);
  assert.ok(match.evidence.some(doc => doc.id === 'A-01'));
  assert.ok(match.answer.indexOf('好物放映室') < match.answer.indexOf('小满的周末'));
  const draft = await api('/chat', 'POST', { message: '以后筛达人要优先实拍，再看互动量' });
  assert.equal(draft.draft.ranking, 'hands-on');
  await api('/skills/creator-match/save-draft', 'POST', { ranking: 'hands-on', baseVersion: 1, sourceTurnId: match.id }, 400);
  const privateSkill = await api('/skills/creator-match/save-draft', 'POST', { ranking: 'hands-on', baseVersion: 1, sourceTurnId: draft.id });
  assert.equal(privateSkill.sourceTurnId, draft.id);
  const rerank = await api('/chat', 'POST', { skillId: privateSkill.id, message: '重跑达人匹配' });
  assert.ok(rerank.answer.indexOf('小满的周末') < rerank.answer.indexOf('好物放映室'));
  await api('/skills/' + privateSkill.id, 'PATCH', { ranking: 'hands-on', baseVersion: 1 });
  await api('/skills/' + privateSkill.id, 'PATCH', { ranking: 'engagement', baseVersion: 1 }, 409);
  const proposal = await api('/skills/' + privateSkill.id + '/proposals', 'POST', { ranking: 'hands-on', baseVersion: 2 }, 201);
  assert.equal(proposal.sourceTurnId, draft.id);
  await api('/proposals/' + proposal.id + '/publish', 'POST', {}, 403);
  const colleague = await api('/identity', 'POST', { id: 'chen' });
  assert.ok(!colleague.skills.some(skill => skill.id === privateSkill.id));
  await api('/skills/' + privateSkill.id, 'PATCH', { ranking: 'engagement', baseVersion: 2 }, 404);
  const bytes = await readFile(new URL('../fixtures/daily-travel-update.pdf', import.meta.url));
  const upload = { key: 'travel-notes', title: '出行指南', product: 'daily', pdf: bytes.toString('base64') };
  await api('/knowledge/documents', 'POST', upload, 403);
  await api('/identity', 'POST', { id: 'admin' });
  await api('/knowledge/documents', 'POST', { ...upload, pdf: Buffer.from('invalid pdf').toString('base64') }, 400);
  const uploaded = await api('/knowledge/documents', 'POST', upload, 201);
  assert.equal(uploaded.chunks, 1);
  assert.ok((await api('/knowledge/documents')).some(doc => doc.evidenceKey === uploaded.evidenceKey));
  assert.ok(!(await outsider('/knowledge/documents')).some(doc => doc.evidenceKey === uploaded.evidenceKey));
  const published = await api('/proposals/' + proposal.id + '/publish', 'POST', {});
  assert.equal(published.version, 2);
  assert.equal(published.ranking, 'hands-on');
  await api('/proposals/' + proposal.id + '/publish', 'POST', {}, 409);
  assert.equal((await outsider('/state')).skills[0].version, 1);
  await api('/identity', 'POST', { id: 'chen' });
  const recent = await api('/chat', 'POST', { skillId: 'creator-match', message: '匹配 KOC' });
  assert.equal(recent.skill.version, 2);
  const opinion = await api('/chat', 'POST', { message: '帮我看包装舆情' });
  assert.equal(opinion.skill.id, 'sentiment');
  assert.deepEqual(opinion.trace.map(item => item.name), ['brand_search', 'summarize_sentiment']);
  const header = { 'Idempotency-Key': 'smoke-key' };
  const config = { sellingPoint: '独立小袋', persona: '家长', format: '出游清单', creatorIds: ['koc-xiaoman'] };
  const first = await api('/mock/production/jobs', 'POST', config, 200, header);
  const retry = await api('/mock/production/jobs', 'POST', config, 200, header);
  assert.equal(first.id, retry.id);
  await api('/mock/production/jobs', 'POST', { ...config, persona: '学生' }, 409, header);
  assert.deepEqual((await api('/mock/production/jobs/' + first.id)).config, config);
  await outsider('/mock/production/jobs/' + first.id, 'GET', undefined, 404);
});

test('novel chat keeps model history separate from brand chat and other visitors', async t => {
  const store = createStore();
  const rag = createRag();
  const histories = [];
  const novel = {
    modelId: 'test', chapters: 300,
    async run({ message, history }) {
      histories.push(history.map(turn => turn.message));
      return { answer: message, trace: [], evidence: [] };
    },
  };
  const server = createApp({ store, rag, novel }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    rag.close();
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';
  const first = await fetch(endpoint + '/state');
  const cookie = first.headers.get('set-cookie').split(';')[0];
  const initial = await first.json();
  assert.deepEqual(initial.novel.turns, []);
  for (const message of ['韩立的金手指是什么？', '什么时候获得的？']) {
    const response = await fetch(endpoint + '/novel/chat', {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ message }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).product, 'novel');
  }
  assert.deepEqual(histories, [[], ['韩立的金手指是什么？']]);
  const own = await fetch(endpoint + '/state', { headers: { Cookie: cookie } }).then(response => response.json());
  assert.equal(own.novel.turns.length, 2);
  assert.deepEqual(own.turns, []);
  const outsider = await fetch(endpoint + '/state').then(response => response.json());
  assert.deepEqual(outsider.novel.turns, []);
  const brand = await fetch(endpoint + '/chat', {
    method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '帮我找近期实拍达人' }),
  });
  assert.equal(brand.status, 200);
  assert.equal((await brand.json()).skill.id, 'creator-match');
});

test('project defaults and session overrides route models and preserve history isolation', async t => {
  const store = createStore();
  const rag = createRag();
  const model = (key, available = true) => ({ key, id: key, name: key, provider: 'test', mode: 'live', available });
  const base = model('brand-base');
  const local = model('local');
  const alternate = model('alternate');
  const models = { projects: {
    brand: { models: [base, local], defaultModel: base },
    novel: { models: [local, alternate, model('unconfigured', false)], defaultModel: local },
  } };
  const runs = [];
  const agent = async ({ message, history, modelSelection }) => {
    runs.push({ message, history: history.map(turn => turn.message), model: modelSelection.key });
    return { answer: message, trace: [], evidence: [] };
  };
  const novel = { modelId: local.id, chapters: 300, run: agent };
  const server = createApp({ store, rag, models, agent, novel }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    rag.close();
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/api';
  const first = await fetch(baseUrl + '/state');
  const cookie = first.headers.get('set-cookie').split(';')[0];
  const api = async (path, method, body, status = 200, own = true) => {
    const result = await fetch(baseUrl + path, {
      method, headers: { ...(own ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(result.status, status);
    return result.json();
  };
  const create = await api('/projects/novel/sessions', 'POST', { name: '独立会话' }, 201);
  const novelModel = '/projects/novel/sessions/' + create.id + '/model';
  await api('/novel/chat', 'POST', { sessionId: create.id, message: '继承本地' });
  await api(novelModel, 'PATCH', { model: 'alternate' });
  await api('/novel/chat', 'POST', { sessionId: create.id, message: '覆盖模型' });
  await api('/projects/novel/model', 'PATCH', { model: 'alternate' });
  await api('/novel/chat', 'POST', { message: '默认会话独立' });
  await api('/projects/novel/model', 'PATCH', { model: null });
  await api(novelModel, 'PATCH', { model: null });
  await api('/novel/chat', 'POST', { sessionId: create.id, message: '恢复继承' });
  await api('/chat', 'POST', { message: '品牌模型独立' });
  await api(novelModel, 'PATCH', { model: 'unconfigured' }, 409);
  await api(novelModel.replace('/novel/', '/brand/'), 'PATCH', { model: 'local' }, 404);
  await api(novelModel, 'PATCH', { model: 'local' }, 404, false);
  assert.deepEqual(runs, [
    { message: '继承本地', history: [], model: 'local' },
    { message: '覆盖模型', history: ['继承本地'], model: 'alternate' },
    { message: '默认会话独立', history: [], model: 'alternate' },
    { message: '恢复继承', history: ['继承本地', '覆盖模型'], model: 'local' },
    { message: '品牌模型独立', history: [], model: 'brand-base' },
  ]);
  const state = await api('/state', 'GET');
  assert.equal(state.projects.novel.defaultModel, 'local');
  assert.deepEqual(state.novel.turns.map(turn => turn.model.key), ['local', 'alternate', 'alternate', 'local']);
});

test('accounts own their workspaces and save encrypted model credentials', async t => {
  const { createVault } = await import('../src/security.js');
  const { randomBytes } = await import('node:crypto');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const folder = await mkdtemp(join(tmpdir(), 'anc-auth-test-'));
  const path = join(folder, 'auth.sqlite');
  const store = createStore(path);
  const rag = createRag();
  const vault = createVault(randomBytes(32));
  const invoked = [];
  const agent = async ({ message, history, providerKey, modelSelection }) => {
    invoked.push({ providerKey, history: history.map(turn => turn.message), provider: modelSelection.provider });
    return { answer: message, trace: [], evidence: [] };
  };
  const checks = [];
  const validateCredential = async (provider, model, key) => {
    checks.push({ provider, model, key });
    if (key === 'fixture-invalid-key') {
      const { AppError } = await import('../src/store.js');
      throw new AppError(422, '提供商拒绝了这个 API Key。');
    }
    return { model, checkedAt: Date.now() };
  };
  const server = createApp({ store, rag, agent, auth: { vault }, validateCredential }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    rag.close();
    await rm(folder, { recursive: true });
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';
  const guest = store.ensureWorkspace();
  store.addTurn(guest, 'lin', { id: 'legacy', message: '旧对话', product: 'daily', skill: { id: 'creator-match' } });
  store.addTurn(guest, 'chen', { id: 'legacy-colleague', message: '另一段历史对话', product: 'daily', skill: { id: 'creator-match' } });
  store.setSessionModel(guest, 'chen', 'brand', { id: 'main', name: '默认会话' }, 'scripted');
  const legacySkill = store.privateCopy(guest, 'chen', 'creator-match', { ranking: 'engagement' });
  const legacyProposal = store.propose(guest, 'chen', legacySkill, { ranking: 'engagement' });
  const legacyJob = store.job(guest, 'chen', 'duplicate-test-token', { angle: 'other' });
  const primaryJob = store.job(guest, 'lin', 'duplicate-test-token', { angle: 'primary' });
  let cookie = 'anc_ws=' + guest;
  const client = async (route, expected, { method = 'GET', body, token = cookie, headers } = {}) => {
    const response = await fetch(endpoint + route, {
      method, headers: { Cookie: token, 'Content-Type': 'application/json', ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, expected);
    const set = response.headers.getSetCookie().find(item => item.startsWith('anc_session='));
    return { body: await response.json(), session: set?.split(';')[0], set };
  };
  assert.equal((await client('/auth/status', 200)).body.canImport, true);
  await client('/state', 401);
  await client('/models/credentials/deepseek', 401, { method: 'PUT', body: { apiKey: 'fixture-private-key' } });
  const credentials = { username: 'alice', password: 'fixture-pass', importWorkspace: true };
  await client('/auth/register', 400, { method: 'POST', body: { ...credentials, password: '' } });
  const registered = await client('/auth/register', 200, { method: 'POST', body: credentials });
  assert.match(registered.set, /HttpOnly/);
  assert.match(registered.set, /SameSite=Strict/);
  cookie = registered.session;
  assert.equal(store.isGuestWorkspace(guest), false);
  const accountState = (await client('/state', 200)).body;
  assert.equal(accountState.actor.name, 'alice');
  assert.equal(accountState.actor.role, 'admin');
  assert.deepEqual(accountState.actors, [accountState.actor]);
  assert.equal(accountState.turns[0].message, '旧对话');
  const legacySession = accountState.projects.brand.sessions.find(session => session.id === accountState.turns[1].sessionId);
  assert.equal(legacySession.name, '历史会话');
  assert.equal(legacySession.model, 'scripted');
  assert.ok(accountState.skills.some(skill => skill.id === legacySkill.id));
  assert.ok(accountState.proposals.some(proposal => proposal.id === legacyProposal.id));
  await client('/identity', 404, { method: 'POST', body: { id: 'chen' } });
  await client('/proposals/' + legacyProposal.id + '/publish', 403, { method: 'POST', body: {} });
  assert.equal(store.job(guest, accountState.actor.id, 'duplicate-test-token', { angle: 'primary' }).id, primaryJob.id);
  assert.equal((await client('/mock/production/jobs/' + legacyJob.id, 200)).body.config.angle, 'other');
  const saved = await client('/models/credentials/deepseek', 200, { method: 'PUT', body: { apiKey: 'fixture-private-key' } });
  const status = saved.body.providerCredentials.find(row => row.provider === 'deepseek');
  assert.ok(status.updatedAt);
  assert.ok(status.validatedAt);
  assert.equal(status.validatedModel, 'deepseek-flash');
  assert.ok(!JSON.stringify(saved.body).includes('fixture-private-key'));
  const encrypted = store.credential(guest, 'deepseek');
  assert.notEqual(encrypted, 'fixture-private-key');
  assert.equal(vault.open(guest, 'deepseek', encrypted), 'fixture-private-key');
  assert.throws(() => vault.open('different-workspace', 'deepseek', encrypted));
  const checkPath = '/models/credentials/deepseek/validate';
  const dryRun = await client(checkPath, 200, { method: 'POST', body: { apiKey: 'fixture-other-key' } });
  assert.equal(dryRun.body.model, 'deepseek-flash');
  assert.equal(store.credential(guest, 'deepseek'), encrypted);
  await client('/models/credentials/deepseek', 422, { method: 'PUT', body: { apiKey: 'fixture-invalid-key' } });
  assert.equal(store.credential(guest, 'deepseek'), encrypted);
  await client(checkPath, 200, { method: 'POST', body: {} });
  assert.deepEqual(checks, [
    { provider: 'deepseek', model: 'deepseek-flash', key: 'fixture-private-key' },
    { provider: 'deepseek', model: 'deepseek-flash', key: 'fixture-other-key' },
    { provider: 'deepseek', model: 'deepseek-flash', key: 'fixture-invalid-key' },
    { provider: 'deepseek', model: 'deepseek-flash', key: 'fixture-private-key' },
  ]);
  await client('/projects/brand/model', 200, { method: 'PATCH', body: { model: 'deepseek:deepseek-flash' } });
  await client('/chat', 200, { method: 'POST', body: { message: '测试模型' } });
  assert.deepEqual(invoked, [{ providerKey: 'fixture-private-key', history: ['旧对话'], provider: 'deepseek' }]);
  await client('/models/credentials/deepseek', 403, { method: 'PUT', body: { apiKey: null }, headers: { Origin: 'http://example.test' } });
  const bob = await client('/auth/register', 200, {
    method: 'POST', token: 'anc_ws=' + guest, body: { ...credentials, username: 'bob' },
  });
  const other = (await client('/state', 200, { token: bob.session })).body;
  assert.deepEqual(other.turns, []);
  assert.equal(other.providerCredentials.find(row => row.provider === 'deepseek').updatedAt, null);
  await client('/models/credentials/deepseek', 200, { method: 'PUT', body: { apiKey: null } });
  assert.equal(store.credential(guest, 'deepseek'), undefined);
  const stale = cookie;
  await client('/auth/logout', 200, { method: 'POST', body: {} });
  await client('/state', 401, { token: stale });
  await client('/auth/login', 401, { method: 'POST', token: '', body: { ...credentials, password: 'wrong' } });
  const login = await client('/auth/login', 200, { method: 'POST', token: '', body: credentials });
  assert.notEqual(login.session, stale);
  assert.equal((await client('/state', 200, { token: login.session })).body.turns.length, 3);
  assert.ok(!store.userByName('alice').passwordHash.includes(credentials.password));
});

test('only system admins publish Skills to all users and manage their status', async t => {
  const { createVault, hashPassword } = await import('../src/security.js');
  const store = createStore();
  const calls = [];
  const novel = {
    modelId: 'qwen-test', chapters: 1, skillOptions: [{ id: 'craft', name: 'craft' }],
    async shareableSkill(id) {
      assert.equal(id, 'craft');
      return { id, version: 'revision-a', body: { name: 'craft', description: 'Analyze writing', instructions: 'fixture craft' } };
    },
    async run({ history, selectedSkill, message }) {
      calls.push({ history, selectedSkill });
      return { answer: message, trace: [], evidence: [] };
    },
  };
  const server = createApp({ store, novel, auth: { vault: createVault(Buffer.alloc(32, 42)) },
    agent: async ({ skill, history, searchBrand }) => {
      calls.push({ skill, history, workspace: (await searchBrand('fixture'))[0] });
      return { answer: skill.instructions, trace: [], evidence: [] };
    },
    rag: { ready: async () => {}, search: async (_query, _product, workspace) => [workspace] },
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  function client() {
    let cookie = '';
    return async (path, expected, method = 'GET', body = {}) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api' + path, {
        method, headers: { Cookie: cookie, 'Content-Type': 'application/json' },
        ...(method !== 'GET' ? { body: JSON.stringify(body) } : {}),
      });
      const data = await response.json();
      assert.equal(response.status, expected, JSON.stringify(data));
      cookie = response.headers.getSetCookie().find(value => value.startsWith('anc_session='))?.split(';')[0] ?? cookie;
      return data;
    };
  }
  const admin = client();
  await admin('/admin', 401);
  await admin('/auth/register', 403, 'POST', { username: 'admin', password: 'fixture-pass' });
  const root = store.createUser('admin', await hashPassword('fixture-pass'), undefined, 'admin');
  await admin('/auth/login', 200, 'POST', { username: 'admin', password: 'fixture-pass' });
  assert.equal((await admin('/state', 200)).account.isAdmin, true);

  const sender = client();
  const recipient = client();
  await sender('/auth/register', 200, 'POST', { username: 'owner', password: 'fixture-pass' });
  await recipient('/auth/register', 200, 'POST', { username: 'recipient', password: 'fixture-pass' });
  assert.equal((await sender('/state', 200)).account.isAdmin, false);
  await sender('/admin', 403);
  await sender('/admin/users/' + root.id, 403, 'PATCH', { disabled: true });
  await admin('/admin/users/' + root.id, 403, 'PATCH', { disabled: true });
  const privateSkill = await sender('/skills/creator-match/fork', 201, 'POST');
  await sender('/chat', 200, 'POST', { message: 'sender only', skillId: privateSkill.id });
  const before = await recipient('/state', 200);
  assert.equal(before.skills.some(skill => skill.id === privateSkill.id), false);
  assert.deepEqual(before.publishedSkills, []);
  await sender('/skill-shares', 404, 'POST', { username: 'recipient', project: 'brand', skillId: privateSkill.id });
  await sender('/admin/skills', 403);
  const dashboard = await admin('/admin', 200);
  const user = dashboard.users.find(item => item.username === 'owner');
  assert.deepEqual(Object.keys(user).sort(), ['disabled', 'id', 'role', 'username']);
  const sources = await admin('/admin/skills', 200);
  const source = sources.find(item => item.username === 'owner' && item.id === privateSkill.id);
  const target = { project: 'brand', workspace: source.workspace, id: source.id };
  await sender('/admin/skills/publications', 403, 'POST', target);
  await admin('/admin/skills/publications', 201, 'POST', target);
  const share = (await recipient('/state', 200)).publishedSkills[0];
  assert.equal(share.mode, 'manual');
  assert.equal(share.version, '1');
  assert.equal((await sender('/state', 200)).publishedSkills[0].id, share.id);
  const newcomer = client();
  await newcomer('/auth/register', 200, 'POST', { username: 'newcomer', password: 'fixture-pass' });
  assert.equal((await newcomer('/state', 200)).publishedSkills[0].id, share.id);
  await sender('/skills/' + privateSkill.id, 200, 'PATCH', { baseVersion: 1, instructions: 'owner update' });
  const used = await recipient('/chat', 200, 'POST', { message: 'shared copy', skillId: share.id });
  assert.equal(used.answer, privateSkill.instructions);
  assert.notEqual(calls.at(-1).workspace, calls[0].workspace);
  assert.deepEqual(calls.at(-1).history, []);
  await recipient('/skills/publications/' + share.id + '/mode', 200, 'PATCH', { mode: 'auto' });
  assert.equal((await recipient('/chat', 200, 'POST', { message: 'automatic' })).skill.id, share.id);
  assert.equal((await newcomer('/state', 200)).publishedSkills[0].mode, 'manual');
  await admin('/admin/skills/publications', 201, 'POST', target);
  assert.equal((await recipient('/chat', 200, 'POST', { message: 'updated version', skillId: share.id })).answer, 'owner update');
  await admin('/admin/skills', 200, 'PATCH', { ...target, disabled: true });
  await sender('/chat', 404, 'POST', { message: 'disabled', skillId: source.id });
  await recipient('/chat', 404, 'POST', { message: 'disabled publication', skillId: share.id });
  await admin('/admin/skills', 200, 'PATCH', { ...target, disabled: false });
  await recipient('/chat', 200, 'POST', { message: 'restored publication', skillId: share.id });
  await recipient('/admin/skills/publications/' + share.id, 403, 'DELETE');
  await admin('/admin/skills/publications/' + share.id, 200, 'DELETE');
  assert.deepEqual((await recipient('/state', 200)).publishedSkills, []);
  await recipient('/chat', 404, 'POST', { message: 'unpublished', skillId: share.id });

  await admin('/admin/skills/publications', 201, 'POST', { project: 'novel', workspace: '', id: 'craft' });
  const novelShare = (await newcomer('/state', 200)).publishedSkills[0];
  await newcomer('/novel/chat', 200, 'POST', { message: 'use craft', skillId: novelShare.id });
  assert.equal(calls.at(-1).selectedSkill.instructions, 'fixture craft');
  assert.equal(calls.at(-1).selectedSkill.version, 'revision-a');
  await newcomer('/chat', 404, 'POST', { message: 'wrong project', skillId: novelShare.id });
  await admin('/admin/users/' + user.id, 200, 'PATCH', { disabled: true });
  await sender('/state', 401);
  await sender('/auth/login', 401, 'POST', { username: 'owner', password: 'fixture-pass' });
  await admin('/admin/users/' + user.id, 200, 'PATCH', { disabled: false });
  await sender('/state', 401);
  await sender('/auth/login', 200, 'POST', { username: 'owner', password: 'fixture-pass' });
});

test('Pi SDK checks an API key with a minimal model call and sanitizes errors', async t => {
  const { createServer } = await import('node:http');
  const { createModelRuntime, validateModelCredential } = await import('../src/models.js');
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    requests.push({ authorization: req.headers.authorization, payload });
    if (req.headers.authorization !== 'Bearer fixture-gateway-key') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid API key: fixture-rejected-key', type: 'authentication_error' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const envelope = { id: 'probe', object: 'chat.completion.chunk', created: 1, model: 'deepseek-flash' };
    for (const choice of [
      { index: 0, delta: { role: 'assistant', content: 'OK' }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: 'stop' },
    ]) {
      res.write('data: ' + JSON.stringify({ ...envelope, choices: [choice] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const createRuntime = async (provider, key) => {
    const runtime = await createModelRuntime(provider, key);
    runtime.registerProvider(provider, {
      baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      api: 'openai-completions',
      models: [{ id: 'deepseek-flash', name: 'Probe model', input: ['text'], reasoning: false,
        contextWindow: 1024, maxTokens: 100,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    });
    return runtime;
  };
  const good = await validateModelCredential('deepseek', 'deepseek-flash', 'fixture-gateway-key', { createRuntime });
  assert.equal(good.model, 'deepseek-flash');
  assert.ok(good.checkedAt);
  assert.equal(requests[0].payload.model, 'deepseek-flash');
  assert.deepEqual(requests[0].payload.messages.map(({ role, content }) => ({ role, content })),
    [{ role: 'user', content: 'Reply only with OK.' }]);
  assert.equal(requests[0].payload.max_tokens, 32);
  assert.equal(requests[0].payload.thinking.type, 'disabled');
  await assert.rejects(validateModelCredential('deepseek', 'deepseek-flash', 'fixture-rejected-key', { createRuntime }),
    error => error.status === 422 && !error.message.includes('fixture-rejected-key'));
});
