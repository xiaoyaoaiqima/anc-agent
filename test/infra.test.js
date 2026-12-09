import test from 'node:test';
import assert from 'node:assert/strict';
import { embeddingConfig } from '../src/embedding.js';
import { createApp } from '../src/app.js';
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
