import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';
import { AppError } from '../src/store.js';

const rag = { ready: async () => {}, search: async () => [], documents: async () => [] };
// The real scripted provider, so the brand test exercises the actual agent loop.
const scripted = { key: 'scripted', id: 'scripted', provider: 'anc-fixture', mode: 'scripted', name: '脚本模型', available: true, cloud: false };
const models = { projects: {
  brand: { models: [scripted], defaultModel: scripted },
  novel: { models: [scripted], defaultModel: scripted },
} };

function startServer(t, options) {
  const store = createStore();
  const server = createApp({ store, rag, ...options }).listen(0, '127.0.0.1');
  return new Promise(resolve => server.once('listening', () => resolve({ store, server })));
}

async function closeServer(t, { store, server }) {
  await new Promise(resolve => server.close(resolve));
  store.close();
}

// Reads a whole SSE response and splits it into {type, data} frames.
async function readSse(response) {
  const text = await response.text();
  return [...text.matchAll(/event: ([a-z_]+)\ndata: (.+)/g)].map(([, type, data]) => ({ type, data: JSON.parse(data) }));
}

test('brand chat streams tool events, text deltas and the final turn over SSE', async t => {
  const { store, server } = await startServer(t, { models });
  t.after(() => closeServer(t, { store, server }));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';

  const response = await fetch(endpoint + '/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '请给常备款找通勤达人', stream: true }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
  // The guest workspace cookie must ride along, or the later /state lands elsewhere.
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  const frames = await readSse(response);
  const types = frames.map(frame => frame.type);

  // The scripted model searches first, so a live tool event must appear with its arguments.
  const tool = frames.find(frame => frame.type === 'tool');
  assert.equal(tool.data.name, 'brand_search');
  assert.match(tool.data.args.query, /通勤/);
  // The scripted model answers in one shot, so deltas are optional here; the
  // novel stub test below covers the delta path deterministically.
  assert.ok(types.includes('tool'), 'expected streamed tool events');
  const done = frames.at(-1);
  assert.equal(done.type, 'done');
  // With an empty fake RAG the scripted answer honestly reports no hits; the
  // streamed turn must still be complete and identical to the persisted one.
  assert.ok(done.data.answer.includes('远岛的收纳簿'));
  assert.deepEqual(done.data.trace.map(item => item.name), ['brand_search', 'find_creators']);

  // The streamed turn is the same one later served from the database.
  const state = await fetch(endpoint + '/state', { headers: cookie ? { Cookie: cookie } : {} }).then(res => res.json());
  assert.ok(state.turns.some(turn => turn.id === done.data.id));
});

test('novel chat streams its pipeline stages and errors surface as SSE events', async t => {
  const events = [];
  const novel = { modelId: 'local', chapters: 1, async run({ onEvent = () => {} }) {
    onEvent({ type: 'stage', label: '规划检索词' });
    onEvent({ type: 'tool', name: 'novel_search', args: { queries: ['镜子 下落'] } });
    onEvent({ type: 'delta', text: '第一段' });
    onEvent({ type: 'delta_reset' });
    onEvent({ type: 'delta', text: '重写后的回答' });
    return { answer: '重写后的回答', trace: [], evidence: [] };
  } };
  const failing = { modelId: 'local', chapters: 1, async run() {
    throw new AppError(504, '所选模型响应超时，请重试。');
  } };

  const first = await startServer(t, { novel });
  const endpoint = 'http://127.0.0.1:' + first.server.address().port + '/api';
  const response = await fetch(endpoint + '/novel/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '李家在哪里捡到镜子？', stream: true }),
  });
  const frames = await readSse(response);
  // The stub bypasses the retrieval pipeline, so no reading-stage event appears.
  assert.deepEqual(frames.map(frame => [frame.type, frame.data.label ?? frame.data.text ?? null]), [
    ['stage', '规划检索词'],
    ['tool', null],
    ['delta', '第一段'],
    ['delta_reset', null],
    ['delta', '重写后的回答'],
    ['done', null],
  ]);
  assert.equal(frames.at(-1).data.answer, '重写后的回答');
  await closeServer(t, first);

  const second = await startServer(t, { novel: failing, models });
  const failingEndpoint = 'http://127.0.0.1:' + second.server.address().port + '/api';
  const failed = await fetch(failingEndpoint + '/novel/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '测试', stream: true }),
  });
  const errorFrames = await readSse(failed);
  assert.deepEqual(errorFrames, [{ type: 'error', data: { message: '所选模型响应超时，请重试。' } }]);
  await closeServer(t, second);
});

test('without the stream flag both chat routes keep their JSON contracts', async t => {
  const novel = { modelId: 'local', chapters: 1, async run({ onEvent = () => {} }) {
    onEvent({ type: 'stage', label: '不应外发' });
    return { answer: 'ok', trace: [], evidence: [] };
  } };
  const { store, server } = await startServer(t, { novel, models });
  t.after(() => closeServer(t, { store, server }));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';

  const brand = await fetch(endpoint + '/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '找达人' }),
  });
  assert.equal(brand.headers.get('content-type'), 'application/json; charset=utf-8');
  const novelTurn = await fetch(endpoint + '/novel/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '问剧情' }),
  });
  assert.equal(novelTurn.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal((await novelTurn.json()).answer, 'ok');
});
