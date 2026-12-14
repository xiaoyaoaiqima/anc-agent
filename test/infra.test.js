import test from 'node:test';
import assert from 'node:assert/strict';
import { embeddingConfig } from '../src/embedding.js';
import { createApp } from '../src/app.js';
import { allowGuestAccess } from '../src/security.js';
import { createStore } from '../src/store.js';

test('embeddingConfig switches cleanly between local, DashScope (Bailian), and SiliconFlow', () => {
  const saved = {
    DASHSCOPE_API_KEY: process.env.DASHSCOPE_API_KEY,
    SILICONFLOW_API_KEY: process.env.SILICONFLOW_API_KEY,
    EMBEDDING_API_KEY: process.env.EMBEDDING_API_KEY,
    EMBEDDING_API_BASE: process.env.EMBEDDING_API_BASE,
    EMBEDDING_MODEL: process.env.EMBEDDING_MODEL,
    EMBEDDING_DIMENSIONS: process.env.EMBEDDING_DIMENSIONS,
  };
  try {
    for (const k of Object.keys(saved)) delete process.env[k];
    assert.equal(embeddingConfig().mode, 'local');

    process.env.DASHSCOPE_API_KEY = 'sk-dashscope-test';
    const dash = embeddingConfig();
    assert.equal(dash.mode, 'api');
    assert.equal(dash.provider, 'dashscope');
    assert.equal(dash.model, 'text-embedding-v3');
    assert.equal(dash.dimensions, 512);
    assert.equal(dash.supportsDimensions, true);

    delete process.env.DASHSCOPE_API_KEY;
    process.env.SILICONFLOW_API_KEY = 'sk-sf-test';
    const sf = embeddingConfig();
    assert.equal(sf.mode, 'api');
    assert.equal(sf.provider, 'siliconflow');
    assert.equal(sf.model, 'BAAI/bge-m3');
    assert.equal(sf.dimensions, 1024);
    assert.equal(sf.supportsDimensions, false);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('GET /api/health reports service, postgres, redis, queue and embedding status', async t => {
  const store = createStore();
  const server = createApp({ store }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, 'novel-studio');
  assert.ok(body.postgres);
  assert.ok(body.redis);
  assert.ok(body.queue);
  assert.ok(body.embedding);
});

test('dashscope and siliconflow embedding API keys can be saved and cleared in DB via settings API', async t => {
  const { randomBytes } = await import('node:crypto');
  const { createVault } = await import('../src/security.js');
  const store = createStore();
  const server = createApp({
    store,
    auth: { vault: createVault(randomBytes(32)) },
    validateCredential: async (_provider, model) => ({ model, checkedAt: Date.now() }),
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  const req = async (path, method = 'GET', body) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    return { status: res.status, body: await res.json() };
  };

  assert.equal((await req('/auth/register', 'POST', { username: 'writer1', password: 'password123' })).status, 200);
  const saved = await req('/models/credentials/dashscope', 'PUT', { apiKey: 'sk-dashscope-db-key-12345' });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.embedding.mode, 'api');
  assert.equal(saved.body.embedding.provider, 'dashscope');
  assert.equal(saved.body.embedding.model, 'text-embedding-v3');
  assert.ok(saved.body.providerCredentials.find(c => c.provider === 'dashscope')?.updatedAt);

  const cleared = await req('/models/credentials/dashscope', 'PUT', { apiKey: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.providerCredentials.find(c => c.provider === 'dashscope')?.updatedAt, null);
});

test('production requires login while local guest mode can be disabled', () => {
  assert.equal(allowGuestAccess({ NODE_ENV: 'production' }), false);
  assert.equal(allowGuestAccess({ NODE_ENV: 'production', ANC_REQUIRE_LOGIN: '0' }), false);
  assert.equal(allowGuestAccess({}), true);
  assert.equal(allowGuestAccess({ ANC_REQUIRE_LOGIN: '1' }), false);
});

test('allowGuest mode lets visitors enter workspace and call models while gating personal API keys', async t => {
  const { randomBytes } = await import('node:crypto');
  const { createVault } = await import('../src/security.js');
  const store = createStore();
  const server = createApp({
    store,
    auth: { vault: createVault(randomBytes(32)), allowGuest: true },
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const stateRes = await fetch(base + '/state');
  assert.equal(stateRes.status, 200);
  const state = await stateRes.json();
  assert.equal(state.guest, true);
  assert.equal(state.account, null);

  const keyRes = await fetch(base + '/models/credentials/deepseek', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ apiKey: 'sk-guest-should-be-blocked' }),
  });
  assert.equal(keyRes.status, 401);
});
