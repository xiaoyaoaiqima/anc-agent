import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { createApp } from '../src/app.js';
import { createStore, AppError } from '../src/store.js';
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
  const novel = { modelId: 'deepseek-flash', chapters: 1, async run({ providerKey }) {
    invoked.push(providerKey);
    return { answer: 'ok', trace: [], evidence: [] };
  } };
  const { client } = await startApp(t, {
    models: { projects: {
      brand: { models: [scripted, deepseek], defaultModel: scripted },
      novel: { models: [scripted, deepseek], defaultModel: scripted },
    } },
    auth: auth(),
    novel,
    validateCredential: async (provider, model) => ({ model, checkedAt: Date.now() }),
  });
  const alice = client();
  await register(alice);
  await alice('/projects/novel/model', 'PATCH', { model: 'deepseek-flash' });
  for (let run = 0; run < 12; run++) assert.equal((await alice('/novel/chat', 'POST', { message: 'run' })).status, 200);
  assert.equal((await alice('/novel/chat', 'POST', { message: 'run' })).status, 429);
  assert.ok(invoked.every(key => key === undefined));
  assert.equal((await alice('/models/credentials/deepseek', 'PUT', { apiKey: 'fixture-own-key' })).status, 200);
  for (let run = 0; run < 5; run++) assert.equal((await alice('/novel/chat', 'POST', { message: 'own key' })).status, 200);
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
  const novel = { modelId: 'scripted', chapters: 1, async run({ message }) {
    throw message === 'timeout' ? new AppError(504, '所选模型响应超时，请重试。')
      : new Error('provider rejected Bearer sk-fixture12345678');
  } };
  const { client } = await startApp(t, {
    models: { projects: {
      brand: { models: [scripted], defaultModel: scripted },
      novel: { models: [scripted], defaultModel: scripted },
    } },
    novel,
  });
  const guest = client();
  const logged = [];
  const original = console.error;
  console.error = line => logged.push(line);
  try {
    assert.deepEqual(await guest('/novel/chat', 'POST', { message: 'provider down' }), { status: 500, body: { error: '处理失败，请稍后再试。' } });
    assert.deepEqual(await guest('/novel/chat', 'POST', { message: 'timeout' }), { status: 504, body: { error: '所选模型响应超时，请重试。' } });
  } finally { console.error = original; }
  assert.match(logged[0], /^POST \/api\/novel\/chat 500 Error: provider rejected \[redacted\]$/m);
  assert.ok(!logged[0].includes('sk-fixture12345678'));
  assert.match(logged[1], /^POST \/api\/novel\/chat 504 AppError: 所选模型响应超时，请重试。$/m);
});

test('read-only demo never opens a workspace, runs a model or accepts writes', async t => {
  const { client } = await startApp(t, { auth: auth() });
  const visitor = client();
  assert.equal((await visitor('/auth/status')).body.readOnlyDemo, true);
  for (const [method, path] of [
    ['GET', '/state'], ['GET', '/writing/works'], ['GET', '/writing/references'],
    ['GET', '/knowledge/novel/works'], ['GET', '/admin'],
    ['POST', '/writing/brainstorm'], ['POST', '/writing/works'],
    ['POST', '/writing/works/demo/chapters/1/generate'], ['POST', '/novel/chat'],
    ['POST', '/knowledge/novel/works'], ['POST', '/models/credentials/deepseek/validate'],
    ['PATCH', '/projects/novel/model'], ['DELETE', '/writing/ideation/sessions/1'],
  ]) {
    assert.equal((await visitor(path, method)).status, 401, path);
  }
  await register(visitor);
  assert.equal((await visitor('/auth/status')).body.readOnlyDemo, false);
  assert.equal((await visitor('/state')).status, 200);
  await visitor('/auth/logout', 'POST');
  assert.equal((await visitor('/auth/status')).body.readOnlyDemo, true);
  assert.equal((await visitor('/state')).status, 401);
});

test('standalone preview has no workspace, model or registration API', async () => {
  const { default: preview } = await import('../pages/api/[[...path]].js');
  for (const [method, url, expected] of [
    ['GET', '/api/auth/status', 200], ['GET', '/api/state', 401],
    ['POST', '/api/auth/register', 401], ['POST', '/api/writing/brainstorm', 401],
    ['GET', '/api/writing/works', 401],
  ]) {
    const res = {
      setHeader() {}, status(code) { this.code = code; return this; },
      json(body) { this.body = body; },
    };
    preview({ method, url }, res);
    assert.equal(res.code, expected, url);
    if (expected === 200) assert.deepEqual(res.body, { enabled: false, readOnlyDemo: true });
  }
});
