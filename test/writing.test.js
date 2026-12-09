import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createBlobStore, blobKey } from '../src/blob-store.js';
import { createWritingStore } from '../src/writing/store.js';
import { buildChapterContext } from '../src/writing/context-builder.js';
import { createWritingPipeline, parseReviewJson, parseBrainstormResponse } from '../src/writing/pipeline.js';
import { createStore } from '../src/store.js';
import { createApp } from '../src/app.js';

const ragStub = { ready: async () => {}, search: async () => [], documents: async () => [] };

test('context builder enforces hard time-point isolation (chapter < N) and excludes uncommitted drafts', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-writing-ctx-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const writing = createWritingStore({ path: join(folder, 'writing.sqlite'), blobs });
  t.after(() => writing.close());

  const work = writing.createWork('ws-1', {
    title: '青冥录',
    bibleMd: '- 主角：林砚（炼气三层，持青铜镜）\n- 师兄：周衡（第1章已死于黑风谷）',
    outlineMd: '- 第2章：林砚逃离黑风谷\n- 第3章（未来）：林砚抵达白石城',
  });
  const ch1 = await writing.createChapter('ws-1', work.id, {
    ordinal: 1, title: '黑风谷夜雨',
    body: '暴雨倾盆，周衡为掩护林砚断后，最终力竭身亡。林砚紧握青铜镜退入林中。',
    summary: '周衡在黑风谷战死，林砚携青铜镜突围。',
    commit: true,
  });
  // Uncommitted draft on Chapter 1 must NEVER leak into Chapter 2 context.
  await writing.createDraftVersion('ws-1', work.id, ch1.id, {
    body: '未提交草稿秘密内容：周衡其实假死。',
    baseCanonRevision: 1,
  });
  const ch2 = await writing.createChapter('ws-1', work.id, {
    ordinal: 2, title: '孤身出谷', goal: '林砚甩开追兵并清点遗物',
    body: '林砚连夜奔逃，在山洞中检查青铜镜。', summary: '林砚脱险并检查青铜镜。', commit: true,
  });
  await writing.createChapter('ws-1', work.id, {
    ordinal: 3, title: '白石城门',
    body: '第三章未来正文：林砚在白石城遇到神秘老者。',
    summary: '未来摘要：白石城奇遇。',
    commit: true,
  });

  const ctx = await buildChapterContext(writing, 'ws-1', work.id, ch2.id);
  assert.equal(ctx.manifest.includedChapters.length, 1);
  assert.equal(ctx.manifest.includedChapters[0].ordinal, 1);
  assert.match(ctx.prompt, /暴雨倾盆/);
  assert.doesNotMatch(ctx.prompt, /未提交草稿秘密内容/);
  assert.doesNotMatch(ctx.prompt, /第三章未来正文/);
  assert.doesNotMatch(ctx.prompt, /未来摘要：白石城奇遇/);
});

test('pipeline drafts, runs independent review, enforces commit boundary and dirty waterline on back-edit', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-writing-pipe-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const writing = createWritingStore({ path: join(folder, 'writing.sqlite'), blobs });
  t.after(() => writing.close());

  const work = writing.createWork('ws-1', {
    title: '青冥录',
    bibleMd: '- 周衡：第1章已阵亡，不可再次活着出场。',
    outlineMd: '- 第2章：林砚独自逃出黑风谷。',
  });
  const ch1 = await writing.createChapter('ws-1', work.id, {
    ordinal: 1, title: '黑风谷夜雨',
    body: '黑风谷中，周衡力战身死，林砚含泪离去。',
    summary: '周衡战死，林砚撤离。',
    commit: true,
  });
  const ch2 = await writing.createChapter('ws-1', work.id, {
    ordinal: 2, title: '孤身出谷', goal: '写林砚脱险后的心理变化',
  });

  const calls = [];
  const pipeline = createWritingPipeline({
    store: writing,
    async callModel({ stage, prompt }) {
      calls.push({ stage, prompt });
      if (stage === 'draft') {
        return '天色微亮，林砚走出黑风谷，却见周衡笑着迎面走来，拍了拍他的肩膀。';
      }
      assert.equal(stage, 'review');
      return JSON.stringify({
        ok: false,
        summary: '林砚出谷遇到周衡。',
        blocking: [{
          rule: '人物生死冲突',
          quote: '却见周衡笑着迎面走来',
          evidence: '设定卡：周衡第1章已阵亡',
          detail: '已阵亡角色周衡在本章活着出场。',
        }],
        advisory: [],
      });
    },
  });

  const generated = await pipeline.generateChapter({
    workspace: 'ws-1', workId: work.id, chapterId: ch2.id,
    modelSelection: { key: 'deepseek:deepseek-flash', provider: 'deepseek', id: 'deepseek-flash', mode: 'live' },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].stage, 'draft');
  assert.equal(calls[1].stage, 'review');
  assert.equal(generated.version.status, 'draft');
  assert.equal(generated.version.bodyBlobKey, blobKey(Buffer.from(generated.draft, 'utf8')));
  assert.equal(generated.review.ok, false);
  assert.equal(generated.review.blocking[0].rule, '人物生死冲突');

  // Author commit boundary: draft does not pollute canon until committed.
  const beforeCommit = await writing.getChapter('ws-1', work.id, ch2.id);
  assert.equal(beforeCommit.activeVersionId, null);

  // Rejecting a draft marks it rejected and blocks committing it.
  const rejected = writing.rejectVersion('ws-1', work.id, ch2.id, generated.version.id);
  assert.equal(rejected.status, 'rejected');
  await assert.rejects(
    () => writing.commitVersion('ws-1', work.id, ch2.id, generated.version.id),
    { status: 409 },
  );

  // Author creates/commits an edited clean version of Chapter 2 while preserving original draft.
  const second = await pipeline.generateChapter({
    workspace: 'ws-1', workId: work.id, chapterId: ch2.id,
    modelSelection: { key: 'scripted', mode: 'scripted' },
  });
  const editedText = '天色微亮，林砚独自走出黑风谷，回望谷口，将周衡的玉佩收入怀中。';
  const committed2 = await writing.commitVersion('ws-1', work.id, ch2.id, second.version.id, {
    expectedActiveVersionId: null,
    editedBody: editedText,
    summary: '林砚独自脱险，收起周衡遗留玉佩。',
  });
  assert.notEqual(committed2.committedVersionId, second.version.id);
  assert.equal(committed2.chapter.activeBody, editedText);
  // Original AI draft remains readable in immutable history.
  const originalDraft = await writing.getVersionBody('ws-1', work.id, ch2.id, second.version.id);
  assert.equal(originalDraft.body, second.draft);

  // Stale expectedActiveVersionId is rejected with 409.
  await assert.rejects(
    () => writing.commitVersion('ws-1', work.id, ch2.id, second.version.id, { expectedActiveVersionId: null }),
    { status: 409 },
  );

  // Back-editing Chapter 1 with canonChanged=false (typo fix) does NOT dirty Chapter 2.
  const typoDraft = await writing.createDraftVersion('ws-1', work.id, ch1.id, {
    body: '黑风谷中，周衡力战身死，林砚含泪离去！',
    baseCanonRevision: committed2.work.canonRevision,
  });
  const typoCommit = await writing.commitVersion('ws-1', work.id, ch1.id, typoDraft.id, { canonChanged: false });
  assert.equal(typoCommit.affectedChapters.length, 0);
  assert.equal(typoCommit.work.dirtyFromChapter, null);

  // Back-editing Chapter 1 with canonChanged=true flags Chapter 2 for review and sets dirtyFromChapter=2.
  const revDraft = await writing.createDraftVersion('ws-1', work.id, ch1.id, {
    body: '黑风谷中，周衡重伤坠崖生死未卜，林砚含泪离去。',
    baseCanonRevision: typoCommit.work.canonRevision,
  });
  const backEdit = await writing.commitVersion('ws-1', work.id, ch1.id, revDraft.id, {
    summary: '周衡坠崖生死未卜，林砚撤离。',
    canonChanged: true,
  });
  assert.deepEqual(backEdit.affectedChapters.map(c => c.ordinal), [2]);
  assert.equal(backEdit.work.dirtyFromChapter, 2);

  // Chapter 3 context receives explicit dirty waterline warning until Chapter 2 is re-confirmed.
  const ch3 = await writing.createChapter('ws-1', work.id, { ordinal: 3, title: '远行', goal: '赶往白石城' });
  const ctx3 = await buildChapterContext(writing, 'ws-1', work.id, ch3.id);
  assert.ok(ctx3.dirtyWarning);
  assert.match(ctx3.prompt, /时间线变更提示/);

  // Re-confirming Chapter 2 clears needs_review and dirtyFromChapter.
  const reconfirm = await writing.commitVersion('ws-1', work.id, ch2.id, committed2.committedVersionId, {
    canonChanged: false,
  });
  assert.equal(reconfirm.work.dirtyFromChapter, null);
  assert.equal(reconfirm.chapter.needsReview, false);
});

test('writing HTTP and SSE routes enforce workspace isolation and complete chapter lifecycle', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-writing-http-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const store = createStore();
  const writingStore = createWritingStore({ path: join(folder, 'writing.sqlite'), blobs });
  const server = createApp({ store, rag: ragStub, blobs, writingStore }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    writingStore.close();
  });
  const home = 'http://127.0.0.1:' + server.address().port;
  function client() {
    let cookie;
    return async (path, method = 'GET', data) => {
      const response = await fetch(home + '/api' + path, {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
        },
        body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
      });
      const created = response.headers.get('set-cookie');
      if (created) cookie = created.split(';')[0];
      return response;
    };
  }

  const author = client();
  const outsider = client();

  const createRes = await author('/writing/works', 'POST', {
    title: '山海行',
    bibleMd: '- 主角：苏青',
    outlineMd: '- 第2章：过江',
  });
  assert.equal(createRes.status, 201);
  const work = await createRes.json();

  // Outsider workspace cannot see or mutate the work.
  assert.equal((await outsider(`/writing/works/${work.id}`)).status, 404);

  const ch1Res = await author(`/writing/works/${work.id}/chapters`, 'POST', {
    ordinal: 1, title: '渡口', body: '苏青站在渡口，等待夜航的乌篷船。', summary: '苏青在渡口等船。', commit: true,
  });
  assert.equal(ch1Res.status, 201);

  const ch2Res = await author(`/writing/works/${work.id}/chapters`, 'POST', {
    ordinal: 2, title: '夜渡', goal: '苏青登船过江',
  });
  assert.equal(ch2Res.status, 201);
  const ch2 = await ch2Res.json();

  // Stream generation via SSE (using scripted model).
  const sseRes = await author(`/writing/works/${work.id}/chapters/${ch2.id}/generate`, 'POST', {
    model: 'scripted', stream: true,
  });
  assert.equal(sseRes.status, 200);
  const rawSse = await sseRes.text();
  assert.match(rawSse, /event: stage/);
  assert.match(rawSse, /event: context/);
  assert.match(rawSse, /event: delta/);
  assert.match(rawSse, /event: review/);
  assert.match(rawSse, /event: done/);

  // Extract done payload and commit.
  const doneMatch = rawSse.match(/event: done\ndata: (.+)\n/);
  assert.ok(doneMatch);
  const generated = JSON.parse(doneMatch[1]);
  assert.equal(generated.version.status, 'draft');

  const commitRes = await author(`/writing/works/${work.id}/chapters/${ch2.id}/versions/${generated.version.id}/commit`, 'POST', {
    expectedActiveVersionId: null,
  });
  assert.equal(commitRes.status, 200);
  const committed = await commitRes.json();
  assert.equal(committed.chapter.activeVersionId, generated.version.id);
  assert.equal(committed.work.canonRevision, 2);
});

test('full 3-stage guided flow: bible -> outline -> chapter 1 & 2 continuation with stage gate', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-writing-3stage-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const store = createStore();
  const writingStore = createWritingStore({ path: join(folder, 'writing.sqlite'), blobs });
  const server = createApp({ store, rag: ragStub, blobs, writingStore }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    writingStore.close();
  });
  const home = 'http://127.0.0.1:' + server.address().port;
  let cookie;
  const req = async (path, method = 'GET', data) => {
    const response = await fetch(home + '/api' + path, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      },
      body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
    });
    const created = response.headers.get('set-cookie');
    if (created) cookie = created.split(';')[0];
    return response;
  };

  // Create empty work
  const work = await (await req('/writing/works', 'POST', { title: '残钱问道' })).json();

  // Stage gate: cannot propose outline before locking bible
  assert.equal((await req(`/writing/works/${work.id}/propose-outline`, 'POST', { model: 'scripted' })).status, 400);

  // Stage 1: propose bible (draft only, does not mutate work until confirmed)
  const proposedBible = await (await req(`/writing/works/${work.id}/propose-bible`, 'POST', {
    premise: '药园杂役得一枚每日回溯三息的残钱，代价消耗寿元',
    model: 'scripted',
  })).json();
  assert.match(proposedBible.bibleMd, /世界与环境/);
  assert.match(proposedBible.bibleMd, /核心人设/);
  assert.match(proposedBible.bibleMd, /金手指与核心卖点/);
  assert.match(proposedBible.bibleMd, /不可违背的硬约束/);
  assert.equal((await (await req(`/writing/works/${work.id}`)).json()).bibleMd, '');

  // Confirm & lock bible
  const locked = await (await req(`/writing/works/${work.id}`, 'PATCH', { bibleMd: proposedBible.bibleMd })).json();
  assert.equal(locked.canonRevision, 1);

  // Stage 2: propose outline & apply to create chapters 1..3
  const proposedOutline = await (await req(`/writing/works/${work.id}/propose-outline`, 'POST', {
    direction: '前三章写药园遇险、初用残钱反杀脱身',
    chapterCount: 3,
    model: 'scripted',
  })).json();
  assert.equal(proposedOutline.chapters.length, 3);
  const outlined = await (await req(`/writing/works/${work.id}/apply-outline`, 'POST', {
    outlineMd: proposedOutline.outlineMd,
    chapters: proposedOutline.chapters,
  })).json();
  assert.equal(outlined.chapters.length, 3);

  // Stage 3: generate & commit Chapter 1, then generate Chapter 2 and confirm Ch1 is injected
  const ch1 = outlined.chapters[0];
  const ch2 = outlined.chapters[1];
  const gen1 = await (await req(`/writing/works/${work.id}/chapters/${ch1.id}/generate`, 'POST', { model: 'scripted' })).json();
  assert.equal(gen1.manifest.includedChapters.length, 0);
  await req(`/writing/works/${work.id}/chapters/${ch1.id}/versions/${gen1.version.id}/commit`, 'POST', { expectedActiveVersionId: null });

  const gen2 = await (await req(`/writing/works/${work.id}/chapters/${ch2.id}/generate`, 'POST', { model: 'scripted' })).json();
  assert.equal(gen2.manifest.includedChapters.length, 1);
  assert.equal(gen2.manifest.includedChapters[0].ordinal, 1);
});

test('brainstorm chat produces structured pitch card and feeds into workbench', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-writing-brainstorm-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const store = createStore();
  const writingStore = createWritingStore({ path: join(folder, 'writing.sqlite'), blobs });
  const server = createApp({ store, rag: ragStub, blobs, writingStore }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
    writingStore.close();
  });
  const home = 'http://127.0.0.1:' + server.address().port;
  const res = await fetch(home + '/api/writing/brainstorm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'scripted',
      messages: [{ role: 'user', content: '我想写民国悬疑，书名定为《雾巷典当》' }],
    }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.pitch.title, '雾巷典当');
  assert.ok(data.pitch.protagonist);
  assert.ok(data.pitch.goldenFinger);
  assert.match(data.bibleMd, /世界与环境/);
  assert.match(data.bibleMd, /金手指与核心卖点/);

  const parsed = parseBrainstormResponse('可以试试《青铜纪》《借命三息》《青石暗账》这三个方向！\n<pitch>{"title":"青铜纪","genre":"仙侠","protagonist":"陈墨","setting":"末法","goldenFinger":"铜镜","coreConflict":"破局","hardRules":["不复活"]}</pitch>');
  assert.equal(parsed.reply, '可以试试《青铜纪》《借命三息》《青石暗账》这三个方向！');
  assert.equal(parsed.pitch.title, '青铜纪');
  assert.deepEqual(parsed.pitch.hardRules, ['不复活']);
  assert.deepEqual(parsed.prompt.options.map(c => c.label), ['《青铜纪》', '《借命三息》', '《青石暗账》']);

  // Independent <choices> block works even when <pitch> is absent (generic wait-for-choice mode)
  const genericChoice = parseBrainstormResponse('金手指的代价你更偏爱哪种？\n<choices>{"question":"选择金手指代价","options":[{"label":"折损寿元","hint":"压迫感强","value":"我选折损寿元"},{"label":"抹除记忆","hint":"悬疑感强","value":"我选抹除记忆"}]}</choices>');
  assert.equal(genericChoice.pitch, null);
  assert.equal(genericChoice.prompt.question, '选择金手指代价');
  assert.deepEqual(genericChoice.prompt.options.map(o => o.label), ['折损寿元', '抹除记忆']);

  // Also verify SSE streaming mode emits delta and done events and persists to ideation session
  let cookie;
  const req = async (path, method = 'GET', data) => {
    const response = await fetch(home + '/api' + path, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
      },
      body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
    });
    const created = response.headers.get('set-cookie');
    if (created) cookie = created.split(';')[0];
    return response;
  };
  const session = await (await req('/writing/ideation/sessions', 'POST', { title: '新灵感对话' })).json();
  const sseRes = await req('/writing/brainstorm', 'POST', {
    sessionId: session.id,
    model: 'scripted',
    stream: true,
    messages: [{ role: 'user', content: '帮我想一个修仙书名，书名定为《青铜问道》' }],
  });
  assert.equal(sseRes.status, 200);
  const sseText = await sseRes.text();
  assert.match(sseText, /event: delta/);
  assert.match(sseText, /event: done/);

  // Verify session persisted messages, prompt, pitch and auto-updated title
  const reloaded = await (await req(`/writing/ideation/sessions/${session.id}`)).json();
  assert.equal(reloaded.messages.length, 2);
  assert.equal(reloaded.pitch.title, '青铜问道');
  assert.equal(reloaded.title, '《青铜问道》');
  assert.ok(reloaded.prompt?.options?.length >= 3);

  // Verify outsider workspace cannot access this ideation session
  const outsiderRes = await fetch(home + `/api/writing/ideation/sessions/${session.id}`);
  assert.equal(outsiderRes.status, 404);

  // Verify delete removes the session
  assert.equal((await req(`/writing/ideation/sessions/${session.id}`, 'DELETE')).status, 200);
  assert.equal((await (await req('/writing/ideation/sessions')).json()).length, 0);
});

test('brainstorm keeps the model running after reading the request and aborts when the client disconnects', { timeout: 5000 }, async t => {
  const store = createStore();
  const writingStore = createWritingStore();
  const reply = '这是来自模拟本地模型的完整回复。';
  const localModels = ['test-local'];
  const modelSignals = [];
  const writingPipeline = createWritingPipeline({
    callModel: async ({ modelSelection, signal, onDelta, prompt }) => {
      assert.equal(modelSelection.provider, 'anc-ollama');
      modelSignals.push(signal);
      await delay(prompt === '断开连接' ? 10_000 : 30, undefined, { signal });
      onDelta?.(reply);
      return reply;
    },
  });
  const server = createApp({ store, rag: ragStub, writingStore, writingPipeline, localModels }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
    writingStore.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/api/writing/brainstorm`;
  const send = (stream, content, signal) => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'ollama:test-local', stream, messages: [{ role: 'user', content }] }),
    signal,
  });

  const normal = await send(false, '测试完整回复');
  assert.equal(normal.status, 200);
  assert.equal((await normal.json()).reply, reply);
  const streamed = await send(true, '测试流式回复');
  const frames = await streamed.text();
  assert.match(frames, /event: delta/);
  assert.match(frames, /event: done/);
  assert.ok(modelSignals.every(signal => !signal.aborted));

  const client = new AbortController();
  const disconnected = await send(true, '断开连接', client.signal);
  assert.equal(disconnected.status, 200);
  const signal = modelSignals.at(-1);
  assert.ok(!signal.aborted);
  const aborted = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  client.abort();
  await aborted;
  assert.ok(signal.aborted);
});

test('brainstorm sends previous assistant replies through the Pi model adapter', async t => {
  const payloads = [];
  const model = 'fixture-local';
  const reply = '下一条模型回复。';
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    payloads.push(JSON.parse(body));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const choice of [
      { index: 0, delta: { role: 'assistant', content: reply }, finish_reason: null },
      { index: 0, delta: {}, finish_reason: 'stop' },
    ]) {
      res.write('data: ' + JSON.stringify({ id: 'fixture', model, choices: [choice] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const previousBase = process.env.ANC_OLLAMA_BASE;
  process.env.ANC_OLLAMA_BASE = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    if (previousBase === undefined) delete process.env.ANC_OLLAMA_BASE;
    else process.env.ANC_OLLAMA_BASE = previousBase;
    await new Promise(resolve => server.close(resolve));
  });

  const pipeline = createWritingPipeline({ localModels: [model] });
  const chat = {
    modelSelection: { key: 'ollama:' + model, id: model, provider: 'anc-ollama', mode: 'live' },
    onEvent: () => {},
  };
  const first = { role: 'user', content: '帮我想一个修仙故事。' };
  const initial = await pipeline.brainstormPitch({ ...chat, messages: [first] });
  assert.equal(initial.reply, reply);
  const followUp = { role: 'user', content: '把主角改成药师。' };
  const result = await pipeline.brainstormPitch({
    ...chat,
    messages: [first, { role: 'assistant', content: initial.reply }, followUp],
  });
  assert.equal(result.reply, reply);
  assert.equal(payloads.length, 2);
  const history = payloads[1].messages.filter(message => message.role !== 'system');
  assert.deepEqual(history.map(({ role, content }) => ({ role, content })), [
    first, { role: 'assistant', content: reply }, followUp,
  ]);
});

test('reference library injects style/scene excerpts into draft only without polluting canon review', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-writing-ref-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const blobs = createBlobStore({ endpoint: '', dir: join(folder, 'blobs') });
  const writing = createWritingStore({ path: join(folder, 'writing.sqlite'), blobs });
  t.after(() => writing.close());

  const fakeLibrary = {
    catalog: () => [{ id: 'ref-book-1', title: '参考古风书', chapters: 10 }],
    searchByVectors: (_ws, _vecs, ids) => ids.includes('ref-book-1') ? [{
      id: 'N10000001',
      documentId: 'ref-book-1',
      book: '参考古风书',
      title: '《参考古风书》第3章 雨夜追杀',
      text: '檐角雨滴如珠坠落，他只淡淡道了一句：“你走不出这条巷子。”',
      score: 0.92,
    }] : [],
  };
  const seenPrompts = {};
  const pipeline = createWritingPipeline({
    store: writing,
    novelLibrary: fakeLibrary,
    embed: async () => [new Float32Array(512)],
    async callModel({ stage, prompt }) {
      seenPrompts[stage] = prompt;
      if (stage === 'draft') return '冷雨拍打青瓦，林砚低声开口，步步逼近对手。';
      return JSON.stringify({ ok: true, summary: '林砚雨夜对峙。', blocking: [], advisory: [] });
    },
  });

  const work = writing.createWork('ws-1', { title: '新作', bibleMd: '- 主角：林砚' });
  const ch1 = await writing.createChapter('ws-1', work.id, { ordinal: 1, title: '雨夜', goal: '写一场冷峻的雨夜对峙' });
  const result = await pipeline.generateChapter({
    workspace: 'ws-1', workId: work.id, chapterId: ch1.id,
    modelSelection: { key: 'deepseek:deepseek-flash', provider: 'deepseek', id: 'deepseek-flash', mode: 'live' },
    referenceBookIds: ['ref-book-1'],
    referenceQuery: '雨夜追杀 对话描写',
  });

  assert.equal(result.manifest.references.length, 1);
  assert.equal(result.manifest.references[0].book, '参考古风书');
  assert.match(seenPrompts.draft, /参考作品写法与场景摘录/);
  assert.match(seenPrompts.draft, /严禁照搬其中人名/);
  assert.match(seenPrompts.draft, /檐角雨滴如珠坠落/);
  // Independent review prompt must stay pure canon (no reference book text).
  assert.doesNotMatch(seenPrompts.review, /檐角雨滴如珠坠落/);
});

test('parseReviewJson tolerates reasoning tags and reports invalid output as blocking', () => {
  const valid = parseReviewJson('<think>检查完毕</think>{"ok":true,"summary":"推进剧情","blocking":[],"advisory":[]}');
  assert.equal(valid.ok, true);
  assert.equal(valid.summary, '推进剧情');

  const invalid = parseReviewJson('无法输出JSON');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.blocking.length, 1);
});
