import test from 'node:test';
import assert from 'node:assert/strict';
import { cpus, totalmem } from 'node:os';
import { hostInfo, probeOllama } from '../src/host.js';
import { novelTimeoutMs } from '../src/novel.js';
import { EMBED_BATCH } from '../src/embedding.js';

const gb = 1073741824;

test('hostInfo reports the machine the app runs on', () => {
  const info = hostInfo();
  assert.ok(info.cores >= 1 && info.cores <= 256);
  assert.ok(info.ramGB > 0);
  assert.equal(typeof info.cpu, 'string');
  assert.ok(info.cpu.length > 0);
});

test('ollama probe reports install, load and GPU placement per model', async t => {
  const model = 'qwen3.8:27b';
  const weights = Math.round(16.5 * gb);
  const fetchImpl = async url => {
    if (url.endsWith('/api/tags')) {
      return { ok: true, json: async () => ({ models: [{ name: model, size: weights }, { name: 'llama3.2:latest', size: 2 * gb }] }) };
    }
    if (url.endsWith('/api/ps')) {
      // Fully resident in GPU memory, the normal Metal case.
      return { ok: true, json: async () => ({ models: [{ name: model, size: weights, size_vram: weights }] }) };
    }
    throw new Error('unexpected ' + url);
  };
  const result = await probeOllama([model, 'missing-model'], { fetchImpl });
  assert.equal(result.reachable, true);
  const info = result.models.find(entry => entry.id === model);
  assert.equal(info.installed, true);
  assert.equal(info.loaded, true);
  assert.equal(info.onGpu, true);
  assert.equal(info.loadedGB, 16.5);
  assert.equal(info.fits, true);
  assert.deepEqual(result.models.find(entry => entry.id === 'missing-model'),
    { id: 'missing-model', installed: false, loaded: false, onGpu: false, loadedGB: null, sizeGB: null, fits: true });
});

test('a model too large for RAM is flagged, and a dead Ollama degrades cleanly', async t => {
  const huge = Math.round(totalmem());
  const fetchImpl = async url => {
    if (url.endsWith('/api/tags')) return { ok: true, json: async () => ({ models: [{ name: 'giant:1t', size: huge }] }) };
    return { ok: true, json: async () => ({ models: [{ name: 'giant:1t', size: huge, size_vram: huge * 0.4 }] }) };
  };
  const result = await probeOllama(['giant:1t'], { fetchImpl });
  assert.equal(result.models[0].fits, false);
  assert.equal(result.models[0].onGpu, false);

  const dead = await probeOllama(['qwen3.8:27b'], { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  assert.equal(dead.reachable, false);
  // The degraded entry keeps the last known weight size, so timeout scaling survives a dead daemon.
  assert.deepEqual(dead.models, [{ id: 'qwen3.8:27b', installed: false, loaded: false, onGpu: false, loadedGB: null, sizeGB: 16.5, fits: true }]);
});

test('the novel timeout scales with model weight and the env var wins', () => {
  assert.equal(novelTimeoutMs(16.5), 300_000);
  assert.equal(novelTimeoutMs(2.3), 180_000);
  assert.equal(novelTimeoutMs(0), 180_000);
  assert.equal(novelTimeoutMs(16.5, '45000'), 45_000);
  assert.equal(novelTimeoutMs(16.5, 'not-a-number'), 300_000);
  assert.equal(novelTimeoutMs(16.5, undefined), 300_000);
});

test('the embedding batch stays within sane bounds on any machine', () => {
  assert.ok(EMBED_BATCH >= 8 && EMBED_BATCH <= 24);
  assert.ok(EMBED_BATCH <= cpus().length * 2);
});
