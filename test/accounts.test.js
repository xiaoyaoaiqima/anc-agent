import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';
import { checkCitations } from '../src/agent.js';
import { AppError } from '../src/store.js';
import { createLimiter, createVault, hashPassword, trustProxy } from '../src/security.js';

const password = 'fixture-pass';
const scripted = { key: 'scripted', id: 'scripted', provider: 'anc-fixture', mode: 'scripted', name: '脚本模型', available: true, cloud: false };
const model = (key, cloud) => ({ key, id: key, name: key, provider: 'test', mode: 'live', available: true, cloud });
const auth = () => ({ vault: createVault(randomBytes(32)) });
const rag = { ready: async () => {}, search: async () => [], documents: async () => [] };

// None of these routes read the knowledge base, so a fake RAG keeps each test offline and fast.
async function startApp(t, options) {
  const store = createStore();
  const server = createApp({ store, rag, ...options }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';
  // Each client keeps its own cookie jar, so one client stands for one visitor or account.
  function client() {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const response = await fetch(endpoint + path, {
        method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      });
      cookie = response.headers.getSetCookie().find(value => /^(anc_session|anc_ws)=/.test(value))?.split(';')[0] ?? cookie;
      return { status: response.status, body: await response.json() };
    };
  }
  return { store, endpoint, client };
}
async function register(client, username = 'alice') {
  const result = await client('/auth/register', 'POST', { username, password });
  assert.equal(result.status, 200, JSON.stringify(result.body));
}
async function until(condition) {
  for (let tries = 0; !condition() && tries < 400; tries++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(condition(), 'expected the novel run to start');
}

test('sign-ins that succeed never use up the login limit', async t => {
  const { client } = await startApp(t, { auth: auth() });
  const alice = client();
  const bob = client();
  await register(alice, 'alice');
  await register(bob, 'bob');
  // Every visitor of a local install, or of a proxy that hides client addresses, shares one address.
  for (let round = 0; round < 13; round++) {
    assert.equal((await alice('/auth/login', 'POST', { username: 'alice', password })).status, 200);
  }
  assert.equal((await bob('/auth/login', 'POST', { username: 'bob', password })).status, 200);
});

test('failed sign-ins lock the account first and the whole address after enough of them', async t => {
  const { client } = await startApp(t, { auth: auth() });
  const alice = client();
  const bob = client();
  await register(alice, 'alice');
  await register(bob, 'bob');
  const wrong = { username: 'alice', password: 'wrong-pass' };
  for (let attempt = 0; attempt < 12; attempt++) {
    assert.equal((await alice('/auth/login', 'POST', wrong)).status, 401);
  }
  // The right password no longer helps alice, while bob's clean record still signs in.
  assert.equal((await alice('/auth/login', 'POST', { username: 'alice', password })).status, 429);
  assert.equal((await bob('/auth/login', 'POST', { username: 'bob', password })).status, 200);
  // alice stays locked, and those attempts spend the address budget without touching other accounts.
  for (let attempt = 0; attempt < 20; attempt++) {
    await alice('/auth/login', 'POST', { username: 'alice', password });
  }
  assert.equal((await bob('/auth/login', 'POST', { username: 'bob', password })).status, 429);
});

test('registration requires a password of at least eight characters', async t => {
  const { client } = await startApp(t, { auth: auth() });
  const guest = client();
  const short = await guest('/auth/register', 'POST', { username: 'alice', password: 'seven77' });
  assert.equal(short.status, 400);
  assert.equal(short.body.error, '密码至少需要 8 位。');
  await register(guest);
});

test('a public origin trusts one proxy hop, so clients keep separate address budgets', async t => {
  const { endpoint } = await startApp(t, { auth: { ...auth(), publicOrigin: 'https://anc.example' } });
  // node:http sends the Host the public origin expects and the header a TLS proxy would add.
  const send = (forwarded, path, body) => new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: Number(new URL(endpoint).port), path, method: 'POST',
      headers: { Host: 'anc.example', 'X-Forwarded-For': forwarded, 'Content-Type': 'application/json' } }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(text) }));
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
  const registerAs = (forwarded, username) => send(forwarded, '/api/auth/register', { username, password });
  const login = (forwarded, username, secret) => send(forwarded, '/api/auth/login', { username, password: secret });
  assert.equal((await registerAs('1.1.1.1', 'alice')).status, 200);
  assert.equal((await registerAs('2.2.2.2', 'bob')).status, 200);
  for (let attempt = 0; attempt < 12; attempt++) await login('1.1.1.1', 'alice', 'wrong-pass');
  for (let attempt = 0; attempt < 17; attempt++) await login('1.1.1.1', 'alice', password);
  // 1.1.1.1 has now spent one registration and 29 sign-in attempts.
  assert.equal((await login('1.1.1.1', 'bob', password)).status, 429);
  // 2.2.2.2 has only registered once.
  assert.equal((await login('2.2.2.2', 'bob', password)).status, 200);
});

test('limiter, proxy trust and credential vault hold at their edges', () => {
  let now = 0;
  const limiter = createLimiter(1000, () => now);
  assert.deepEqual([limiter.take('a'), limiter.take('a'), limiter.take('b')], [0, 1, 0]);
  limiter.untake('a');
  limiter.untake('missing');
  assert.equal(limiter.take('a'), 1);
  limiter.reset('a');
  assert.equal(limiter.take('a'), 0);
  now = 1000;
  assert.equal(limiter.take('a'), 0);

  assert.deepEqual([trustProxy(undefined, false), trustProxy(undefined, true), trustProxy(' 2 ', false), trustProxy('loopback', false)],
    [false, 1, 2, 'loopback']);

  const vault = createVault(randomBytes(32));
  const sealed = vault.seal('workspace', 'deepseek', 'fixture-secret-key');
  assert.equal(vault.open('workspace', 'deepseek', sealed), 'fixture-secret-key');
  assert.throws(() => vault.open('workspace', 'openai', sealed));
  assert.throws(() => vault.open('workspace', 'deepseek', 'A' + sealed.slice(1)));
  assert.throws(() => createVault(randomBytes(16)), /32 字节/);
});

test('an account with its own API key is not charged to the demo quota', async t => {
  const invoked = [];
  const deepseek = { ...model('deepseek-flash', true), provider: 'deepseek' };
  const { client } = await startApp(t, {
    models: { projects: { brand: { models: [scripted, deepseek], defaultModel: scripted } } },
    auth: auth(),
    validateCredential: async (provider, model) => ({ model, checkedAt: Date.now() }),
    agent: async ({ providerKey }) => {
      invoked.push(providerKey);
      return { answer: 'ok', trace: [], evidence: [] };
    },
  });
  const alice = client();
  await register(alice);
  await alice('/projects/brand/model', 'PATCH', { model: 'deepseek-flash' });
  // On the server's key, a workspace gets twelve live runs per ten minutes.
  for (let run = 0; run < 12; run++) assert.equal((await alice('/chat', 'POST', { message: 'run' })).status, 200);
  assert.equal((await alice('/chat', 'POST', { message: 'run' })).status, 429);
  assert.ok(invoked.every(key => key === undefined));
  // Once the account saves its own key, that provider's limits are the only ones.
  assert.equal((await alice('/models/credentials/deepseek', 'PUT', { apiKey: 'fixture-own-key' })).status, 200);
  for (let run = 0; run < 5; run++) assert.equal((await alice('/chat', 'POST', { message: 'own key' })).status, 200);
  assert.deepEqual(invoked.slice(12), Array(5).fill('fixture-own-key'));
});

test('novel runs are isolated per workspace while the local model stays serialized', async t => {
  const started = [];
  const pending = [];
  const novel = { modelId: 'local', chapters: 1, async run({ message }) {
    started.push(message);
    await new Promise(resolve => pending.push(resolve));
    return { answer: message, trace: [], evidence: [] };
  } };
  const { client } = await startApp(t, { models: { projects: {
    brand: { models: [scripted], defaultModel: scripted },
    novel: { models: [model('local', false), model('cloud', true)], defaultModel: model('local', false) },
  } }, novel });
  const first = client();
  const second = client();
  await first('/state');
  await second('/state');
  const ask = (who, message) => who('/novel/chat', 'POST', { message });
  const release = () => { for (const resolve of pending.splice(0)) resolve(); };

  const localRun = ask(first, 'local-first');
  await until(() => started.includes('local-first'));
  assert.match((await ask(first, 'local-second')).body.error, /上一条问题/);
  const blocked = await ask(second, 'local-other');
  assert.equal(blocked.status, 429);
  assert.match(blocked.body.error, /本地模型正在处理另一位用户/);
  release();
  assert.equal((await localRun).status, 200);

  // A cloud model has no shared capacity to protect, so other workspaces no longer wait.
  for (const who of [first, second]) await who('/projects/novel/model', 'PATCH', { model: 'cloud' });
  const mine = ask(first, 'cloud-first');
  await until(() => started.includes('cloud-first'));
  const theirs = ask(second, 'cloud-second');
  await until(() => started.includes('cloud-second'));
  assert.equal((await ask(second, 'cloud-again')).status, 429);
  release();
  assert.equal((await mine).status, 200);
  assert.equal((await theirs).status, 200);
});

test('key validation is limited per account', async t => {
  let checks = 0;
  const { client } = await startApp(t, { auth: auth(),
    validateCredential: async (provider, model) => { checks++; return { model, checkedAt: Date.now() }; } });
  const alice = client();
  await register(alice);
  for (let check = 0; check < 10; check++) {
    assert.equal((await alice('/models/credentials/deepseek/validate', 'POST', { apiKey: 'fixture-own-key' })).status, 200);
  }
  assert.equal((await alice('/models/credentials/deepseek/validate', 'POST', { apiKey: 'fixture-own-key' })).status, 429);
  // Saving a key validates it too, so it draws on the same budget.
  assert.equal((await alice('/models/credentials/deepseek', 'PUT', { apiKey: 'fixture-own-key' })).status, 429);
  assert.equal(checks, 10);
});

test('server failures are logged with their route and without keys', async t => {
  const { client } = await startApp(t, {
    models: { projects: { brand: { models: [scripted], defaultModel: scripted } } },
    agent: async ({ message }) => {
      throw message === 'timeout' ? new AppError(504, '所选模型响应超时，请重试。')
        : new Error('provider rejected Bearer sk-fixture12345678');
    },
  });
  const guest = client();
  const logged = [];
  const original = console.error;
  console.error = line => logged.push(line);
  try {
    assert.deepEqual(await guest('/chat', 'POST', { message: 'provider down' }), { status: 500, body: { error: '处理失败，请稍后再试。' } });
    assert.deepEqual(await guest('/chat', 'POST', { message: 'timeout' }), { status: 504, body: { error: '所选模型响应超时，请重试。' } });
  } finally { console.error = original; }
  assert.match(logged[0], /^POST \/api\/chat 500 Error: provider rejected \[redacted\]$/m);
  assert.ok(!logged[0].includes('sk-fixture12345678'));
  assert.match(logged[1], /^POST \/api\/chat 504 AppError: 所选模型响应超时，请重试。$/m);
});

test('citations that name no retrieved evidence are dropped from an answer', () => {
  const evidence = new Map([['A-01', { id: 'A-01' }], ['U-1a2b3c4d-v3-2', { id: 'U-1a2b3c4d-v3-2' }]]);
  const checked = checkCitations('独立小袋 [A-01] 适合携带 [A-99]，见 [a-01] 与 [U-1a2b3c4d-v3-2]。', evidence);
  assert.equal(checked.answer, '独立小袋 [A-01] 适合携带，见 [A-01] 与 [U-1a2b3c4d-v3-2]。');
  assert.deepEqual(checked.dropped, ['[A-99]']);
  // Novel citations and bare evidence numbers are not brand citations and stay untouched.
  assert.equal(checkCitations('原文 [N12] 提到 A-01。', evidence).answer, '原文 [N12] 提到 A-01。');
});

test('scripted answers keep their citations, and evidence carries its document key', async t => {
  const hit = { id: 'A-01', key: 'daily-spec', product: 'daily', title: '产品规格 · 现行版', tags: [], text: '独立小袋包装',
    version: 2, page: 1, source: '产品规格 PDF · 第 1 页', channels: ['向量召回'] };
  const { client } = await startApp(t, { models: { projects: { brand: { models: [scripted], defaultModel: scripted } } },
    rag: { ...rag, search: async () => [hit] } });
  const turn = await client()('/chat', 'POST', { message: '请给常备款找通勤达人' });
  assert.equal(turn.status, 200);
  assert.deepEqual(turn.body.trace.map(item => item.name), ['brand_search', 'find_creators']);
  assert.match(turn.body.answer, /\[A-01\] 产品规格 · 现行版/);
  assert.equal(turn.body.evidence[0].key, 'daily-spec');
});

test('members request publication and the admin decides on the version that was reviewed', async t => {
  const { store, client } = await startApp(t, { auth: { vault: createVault(Buffer.alloc(32, 42)) },
    agent: async ({ skill }) => ({ answer: skill.instructions, trace: [], evidence: [] }) });
  store.createUser('admin', await hashPassword(password), undefined, 'admin');
  const must = who => async (path, expected, method = 'GET', body) => {
    const result = await who(path, method, body);
    assert.equal(result.status, expected, JSON.stringify(result.body));
    return result.body;
  };
  const admin = must(client());
  const owner = must(client());
  const reader = must(client());
  await admin('/auth/login', 200, 'POST', { username: 'admin', password });
  await owner('/auth/register', 200, 'POST', { username: 'owner', password });
  await reader('/auth/register', 200, 'POST', { username: 'reader', password });
  const requestPath = id => '/skills/' + id + '/publication-requests';
  const decidePath = id => '/admin/publication-requests/' + id + '/decide';

  // Workspace built-ins already belong to every account, so only a private Skill can be requested.
  await owner(requestPath('creator-match'), 403, 'POST');
  const skill = await owner('/skills/creator-match/fork', 201, 'POST');
  await owner('/skills/' + skill.id, 200, 'PATCH', { baseVersion: 1, instructions: 'first draft' });
  const request = await owner(requestPath(skill.id), 201, 'POST');
  assert.equal(request.version, 2);
  await owner(requestPath(skill.id), 409, 'POST');
  assert.deepEqual((await owner('/state', 200)).publicationRequests,
    [{ skillId: skill.id, version: 2, status: 'pending', reason: null }]);
  // A pending request shares nothing yet, and only the admin sees the queue.
  assert.deepEqual((await reader('/state', 200)).publishedSkills, []);
  await owner(decidePath(request.id), 403, 'POST', { approve: true });
  const [queued] = (await admin('/admin', 200)).publicationRequests;
  assert.equal(queued.id, request.id);
  assert.equal(queued.username, 'owner');
  assert.equal(queued.instructions, 'first draft');
  assert.ok(!('body' in queued));
  await admin(decidePath(request.id), 400, 'POST', { approve: 'yes' });
  await admin(decidePath('missing'), 404, 'POST', { approve: true });

  // The owner keeps editing while waiting, so this one is sent back with a reason.
  await owner('/skills/' + skill.id, 200, 'PATCH', { baseVersion: 2, instructions: 'second draft' });
  await admin(decidePath(request.id), 200, 'POST', { approve: false, reason: '  补充排序依据  ' });
  assert.deepEqual((await admin('/admin', 200)).publicationRequests, []);
  assert.deepEqual((await owner('/state', 200)).publicationRequests,
    [{ skillId: skill.id, version: 2, status: 'rejected', reason: '补充排序依据' }]);
  await admin(decidePath(request.id), 409, 'POST', { approve: true });
  const again = await owner(requestPath(skill.id), 201, 'POST');
  assert.equal(again.version, 3);
  await admin(decidePath(again.id), 200, 'POST', { approve: true });
  const [shared] = (await reader('/state', 200)).publishedSkills;
  assert.equal(shared.project, 'brand');
  assert.equal(shared.name, skill.name);
  assert.equal(shared.version, '3');
  // Approval publishes the reviewed text, even once the owner has saved a newer one.
  await owner('/skills/' + skill.id, 200, 'PATCH', { baseVersion: 3, instructions: 'third draft' });
  const used = await reader('/chat', 200, 'POST', { message: 'use the shared skill', skillId: shared.id });
  assert.equal(used.answer, 'second draft');

  // A Skill the admin disabled can be sent back, but not published.
  await owner(requestPath(skill.id), 201, 'POST');
  const { workspace } = store.userByName('owner');
  await admin('/admin/skills', 200, 'PATCH', { project: 'brand', workspace, id: skill.id, disabled: true });
  const latest = (await admin('/admin', 200)).publicationRequests[0];
  await admin(decidePath(latest.id), 409, 'POST', { approve: true });
  await admin(decidePath(latest.id), 200, 'POST', { approve: false });
});
