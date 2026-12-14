import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNovelLibrary, decodeNovelText, parseChapters, splitBody, PASSAGE_ID_OFFSET } from '../src/novel-library.js';
import { createNovelAgent, parseJsonResponse, resolveCatalogScope } from '../src/novel.js';
import { createApp } from '../src/app.js';
import { createStore } from '../src/store.js';

// 512-dimensional vectors are the storage contract; the value is deterministic per text.
const fakeEmbed = async texts => texts.map(text => {
  const vector = new Float32Array(512);
  vector[0] = text.length;
  return vector;
});
const rag = { ready: async () => {}, search: async () => [], documents: async () => [] };
// Library methods throw synchronously, and assert.rejects only matches rejections.
const rejects = (fn, pattern) => assert.rejects(() => Promise.resolve().then(fn), pattern);
const book = `玄鉴仙族
作者：测试
简介：一本测试用的书。

第1章 初入
　　陆江仙做了一个很长很长的梦。
　　他醒了。

第2章 李家
　　李木田寅时醒了。
　　窗外夜色浓重。

第十四回 试炼
　　十四回的标题用汉字数字。
`;
async function waitReady(library, workspace, id, tries = 100) {
  for (let i = 0; i < tries; i++) {
    const work = library.works(workspace).find(item => item.id === id);
    if (work?.status === 'ready' || work?.status === 'failed') return work;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('导入任务没有在预期时间内结束');
}

test('chapter recognition handles front matter, numerals and heading-less short stories', () => {
  const chapters = parseChapters(book);
  assert.deepEqual(chapters.map(chapter => [chapter.label, chapter.title, chapter.number]), [
    ['卷首', '作品信息', 0], ['第1章', '初入', 1], ['第2章', '李家', 2], ['第十四回', '试炼', 14],
  ]);
  assert.equal(chapters[0].firstLine, 1);
  assert.match(chapters[0].body, /简介：一本测试用的书/);
  assert.equal(chapters[1].firstLine, 5);
  assert.match(chapters[2].body, /李木田寅时醒了/);
  assert.ok(!chapters[2].body.includes('十四回的标题'));

  const short = parseChapters('　　只有一个段落的故事。\n　　第二段。');
  assert.equal(short.length, 1);
  assert.equal(short[0].title, '全文');
  assert.equal(short[0].number, null);
  const special = parseChapters('序章\n　　一切开始之前。\n第1章 开端\n　　正文。');
  assert.deepEqual(special.map(chapter => chapter.label), ['序章', '第1章']);
  assert.throws(() => parseChapters('\n\n　　\n'), { status: 422 });
});

test('passage splitting keeps original line numbers and splits oversized paragraphs', () => {
  const body = ['一', '二', '三'].map((n, index) => `${n}段内容${'字'.repeat(index * 40)}`).join('\n');
  const passages = splitBody(body, 60);
  assert.ok(passages.length >= 2);
  // The passage text must be the real body, never a joined object placeholder;
  // grouped paragraphs keep their newlines, so compare with them stripped.
  assert.equal(passages.map(p => p.text).join('').replace(/\n/g, ''), body.replace(/\n/g, ''));
  const firstLines = passages.map(p => p.firstLine);
  assert.equal(firstLines[0], 1);
  assert.ok(firstLines.every((line, index) => index === 0 || line >= firstLines[index - 1]));
  assert.equal(passages.at(-1).lastLine, 3);
  const long = splitBody('长'.repeat(200) + '。短句。', 60);
  assert.ok(long.every(passage => passage.text.length <= 130));
  assert.equal(long.map(p => p.text).join(''), '长'.repeat(200) + '。短句。');
  const single = splitBody('独句成段。', 60);
  assert.deepEqual(single.map(p => [p.firstLine, p.lastLine]), [[1, 1]]);
  assert.equal(single[0].text, '独句成段。');
});

test('import lifecycle: processing state, chapters, hash reuse and version switch', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-lib-'));
  const path = join(folder, 'novel.sqlite');
  // A slow embed keeps the processing window observable for deterministic asserts.
  const library = createNovelLibrary({ path, embed: async texts => {
    await new Promise(resolve => setTimeout(resolve, 25));
    return fakeEmbed(texts);
  } });
  t.after(async () => { library.close(); await rm(folder, { recursive: true }); });
  const workspace = 'ws-a';

  const created = await library.import(workspace, { title: '玄鉴仙族', text: book });
  const processing = library.works(workspace).find(work => work.id === created.id);
  assert.equal(processing.status, 'processing');
  await rejects(() => library.chapters(workspace, created.id), { status: 409 });

  const ready = await waitReady(library, workspace, created.id);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.chapterCount, 4);
  const chapters = library.chapters(workspace, created.id);
  assert.equal(chapters.length, 4);
  assert.equal(chapters[1].title, '初入');
  const chapter = library.readChapter(workspace, created.id, 3);
  assert.equal(chapter.title, '李家');
  assert.equal(chapter.work.title, '玄鉴仙族');
  assert.equal(chapter.previous.title, '初入');
  assert.equal(chapter.next.title, '试炼');
  assert.match(chapter.text, /窗外夜色浓重/);

  // The same text re-uploaded to the SAME work reuses its version; nothing is re-embedded.
  const again = await library.importVersion(workspace, created.id, book);
  assert.equal(again.id, created.versionId);
  assert.equal(again.reused, true);
  assert.equal(library.works(workspace).length, 1);

  // A new version switches the active one once ready; the work keeps its id.
  const updated = await library.importVersion(workspace, created.id, book + '\n第3章 后续\n　　新的章节。');
  assert.notEqual(updated.versionId, created.versionId);
  const switched = await waitReady(library, workspace, created.id);
  assert.equal(switched.status, 'ready');
  assert.equal(library.chapters(workspace, created.id).length, 5);
  assert.equal(library.work(workspace, created.id).versions.length, 2);
});

test('a failed import keeps the previous version serving and reports the reason', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-lib-'));
  const library = createNovelLibrary({ path: join(folder, 'novel.sqlite'), embed: async texts => {
    if (texts.some(text => text.includes('坏数据'))) throw new Error('embedder exploded');
    return fakeEmbed(texts);
  } });
  t.after(async () => { library.close(); await rm(folder, { recursive: true }); });
  const workspace = 'ws-a';
  const first = await library.import(workspace, { title: '第一版', text: book });
  assert.equal((await waitReady(library, workspace, first.id)).status, 'ready');

  const brokenText = '第1章 后续\n　　这段正文的坏数据会让向量模型失败。';
  const broken = await library.importVersion(workspace, first.id, brokenText);
  const failed = await waitReady(library, workspace, first.id, 200);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /embedder exploded|导入处理失败/);
  // Retrying the same content re-queues the failed version instead of dead-ending.
  const retry = await library.importVersion(workspace, first.id, brokenText);
  assert.equal(retry.reused, true);
  assert.equal(retry.versionId, broken.versionId);
  // The previously ready version still serves chapters while the new one failed.
  assert.equal(library.chapters(workspace, first.id).length, 4);
});

test('works stay private to their workspace', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-lib-'));
  const library = createNovelLibrary({ path: join(folder, 'novel.sqlite'), embed: fakeEmbed });
  t.after(async () => { library.close(); await rm(folder, { recursive: true }); });
  const mine = await library.import('ws-a', { title: '私藏书', text: book });
  await waitReady(library, 'ws-a', mine.id);
  assert.deepEqual(library.works('ws-b'), []);
  await rejects(() => library.chapters('ws-b', mine.id), { status: 404 });
  await rejects(() => library.readChapter('ws-b', mine.id, 1), { status: 404 });
  await rejects(() => library.importVersion('ws-b', mine.id, book), { status: 404 });

  // Shared works ('' workspace) are visible everywhere but only re-versioned by the CLI.
  const shared = await library.import('', { title: '共享书', text: book });
  await waitReady(library, '', shared.id);
  assert.ok(library.works('ws-b').some(work => work.id === shared.id));
  assert.ok(library.readChapter('ws-b', shared.id, 1));
  await rejects(() => library.importVersion('ws-b', shared.id, book), { status: 403 });
  assert.equal((await library.importVersion('', shared.id, book)).reused, true);
});

test('an interrupted import is re-run after reopening the library', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-lib-'));
  const path = join(folder, 'novel.sqlite');
  const blocked = createNovelLibrary({ path, embed: () => new Promise(() => {}) });
  const created = await blocked.import('ws-a', { title: '中断的书', text: book });
  await new Promise(resolve => setTimeout(resolve, 20));
  blocked.close();

  const reopened = createNovelLibrary({ path, embed: fakeEmbed });
  t.after(async () => { reopened.close(); await rm(folder, { recursive: true }); });
  const ready = await waitReady(reopened, 'ws-a', created.id);
  assert.equal(ready.status, 'ready');
  assert.equal(reopened.chapters('ws-a', created.id).length, 4);
});

test('catalog and scoped vector search keep a per-book quota', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-lib-'));
  const library = createNovelLibrary({ path: join(folder, 'novel.sqlite'), embed: fakeEmbed });
  t.after(async () => { library.close(); await rm(folder, { recursive: true }); });
  const fiveChapters = ['第1章 甲\n　　甲内容独一无二甲。', '第2章 乙\n　　乙内容。', '第3章 丙\n　　丙内容。',
    '第4章 丁\n　　丁内容。', '第5章 戊\n　　戊内容。'].join('\n');
  const wide = await library.import('', { title: '大部头', text: `大部头\n\n${fiveChapters}` });
  const narrow = await library.import('ws-a', { title: '小书', text: '小书\n\n第1章 独白\n　　小书自己的句子。\n第2章 独白二\n　　小书第二句。' });
  await waitReady(library, '', wide.id);
  await waitReady(library, 'ws-a', narrow.id);

  const catalog = library.catalog('ws-a').map(book => book.title).sort();
  assert.deepEqual(catalog, ['大部头', '小书']);

  // Querying with the exact vector of a known passage puts that passage on top.
  const query = await fakeEmbed(['甲内容独一无二甲。']);
  const all = library.searchByVectors('ws-a', query);
  assert.equal(all[0].text, '甲内容独一无二甲。');
  assert.equal(all[0].book, '大部头');
  assert.ok(all.every(hit => /^N1\d{7,}$/.test(hit.id) && Number(hit.id.slice(1)) >= PASSAGE_ID_OFFSET));
  // Per-book quota: five chapters may yield at most passagesPerChapter * chaptersPerDocument.
  const fromWide = all.filter(hit => hit.documentId === wide.id);
  assert.ok(fromWide.length <= 6 && fromWide.length >= 2, `expected quota-bounded hits, got ${fromWide.length}`);
  assert.ok(fromWide.every(hit => hit.title.startsWith('《大部头》')));

  const scoped = library.searchByVectors('ws-a', query, [narrow.id]);
  assert.ok(scoped.length >= 1);
  assert.ok(scoped.every(hit => hit.documentId === narrow.id && hit.book === '小书' && hit.title.startsWith('《小书》')));
  assert.deepEqual(library.searchByVectors('ws-a', query, ['missing-id']), []);
  assert.deepEqual(library.searchByVectors('ws-a', []), []);

  // Model routing is a quota tilt, not a filter: non-priority books keep one passage.
  const tilted = library.searchByVectors('ws-a', query, null, [wide.id]);
  assert.equal(tilted.filter(hit => hit.documentId === narrow.id).length, 1);
  assert.ok(tilted.filter(hit => hit.documentId === wide.id).length >= 2);
  const untilted = library.searchByVectors('ws-a', query);
  assert.ok(untilted.filter(hit => hit.documentId === narrow.id).length >= 2);

  // A book still building its index never enters the catalog or the search.
  const pending = await library.import('ws-a', { title: '未完成', text: '第1章 处理中\n　　还没索引完。' });
  assert.deepEqual(library.searchByVectors('ws-a', query, [pending.id]), []);
  assert.ok(!library.catalog('ws-a').some(book => book.title === '未完成'));
});

test('planner routing answers reduce to a valid two-book scope', () => {
  const catalog = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(resolveCatalogScope(catalog, ['b', 'zzz', 'a', 'a']), ['b', 'a']);
  assert.equal(resolveCatalogScope(catalog, ['zzz']), null);
  assert.equal(resolveCatalogScope(catalog, []), null);
  assert.equal(resolveCatalogScope(catalog, 'a'), null);
  assert.equal(resolveCatalogScope(catalog, undefined), null);
  assert.deepEqual(resolveCatalogScope([], ['a']), null);
  // createNovelAgent without a database path stays a construction error.
  assert.throws(() => createNovelAgent({ library: null, enabledSkills: [] }), /数据库/);
});

test('planner JSON parsing tolerates reasoning wrappers and prose', () => {
  const response = text => ({ content: [{ type: 'text', text }] });
  assert.deepEqual(parseJsonResponse(response('<think>长篇思考</think>{"coverage":"single_scene","documents":["a"]}')),
    { coverage: 'single_scene', documents: ['a'] });
  assert.deepEqual(parseJsonResponse(response('模型先说了几句话。\n{"queries":["一"]}尾随文本')),
    { queries: ['一'] });
  assert.deepEqual(parseJsonResponse(response('{"queries":["一"')), {});
  assert.deepEqual(parseJsonResponse(response('没有任何 JSON')), {});
});

test('novel work routes scope to the workspace and stream import status', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'anc-novel-lib-'));
  const store = createStore();
  const library = createNovelLibrary({ path: join(folder, 'novel.sqlite'), embed: fakeEmbed });
  const local = { key: 'local', id: 'local', name: 'local', provider: 'test', mode: 'live', available: true };
  const novel = { modelId: 'local', chapters: 1, passageCount: 1, async run({ message }) {
    return { answer: message, trace: [], evidence: [] };
  } };
  const server = createApp({ store, rag, novel, novelLibrary: library, models: { projects: {
    brand: { models: [], defaultModel: local },
    novel: { models: [local], defaultModel: local },
  } } }).listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    library.close();
    await rm(folder, { recursive: true });
  });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api';
  const client = () => {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const response = await fetch(endpoint + path, {
        method, headers: { ...(cookie ? { Cookie: cookie } : {}), 'Content-Type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      });
      cookie = response.headers.getSetCookie().find(value => value.startsWith('anc_ws='))?.split(';')[0] ?? cookie;
      return { status: response.status, body: await response.json() };
    };
  };
  const mine = client();
  const other = client();

  const created = await mine('/knowledge/novel/works', 'POST', { title: '玄鉴仙族', text: book });
  assert.equal(created.status, 202);
  assert.ok(created.body.jobId);
  assert.equal((await mine('/knowledge/novel/works', 'POST', { text: book })).status, 400);
  assert.equal((await mine('/knowledge/novel/works', 'POST', { title: '太大', text: '长'.repeat(8_000_001) })).status, 400);
  await other('/knowledge/novel/works', 'POST', { title: '别人的书', text: book });

  let info;
  for (let i = 0; i < 100; i++) {
    info = await mine('/knowledge/novel/works/' + created.body.id);
    if (info.body.status === 'ready' || info.body.status === 'failed') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(info.status, 200);
  assert.equal(info.body.status, 'ready');
  assert.equal(info.body.chapters.length, 4);

  const list = await other('/knowledge/novel/works');
  assert.equal(list.body.length, 1);
  assert.equal(list.body[0].title, '别人的书');
  await assert.equal((await other('/knowledge/novel/works/' + created.body.id)).status, 404);
  await assert.equal((await other(`/knowledge/novel/works/${created.body.id}/chapters/1`)).status, 404);

  const chapter = await mine(`/knowledge/novel/works/${created.body.id}/chapters/3`);
  assert.equal(chapter.body.title, '李家');
  assert.equal(chapter.body.previous.title, '初入');
  assert.equal((await mine(`/knowledge/novel/works/${created.body.id}/chapters/0`)).status, 404);
  assert.equal((await mine(`/knowledge/novel/works/${created.body.id}/chapters/99`)).status, 404);
  assert.equal((await mine(`/knowledge/novel/works/missing/chapters/1`)).status, 404);

  // Session book scope: validated, persisted per session, cleared with null.
  const others = await other('/knowledge/novel/works');
  assert.equal((await mine('/projects/novel/sessions/main/documents', 'PATCH', { documents: [others.body[0].id] })).status, 404);
  assert.equal((await mine('/projects/novel/sessions/main/documents', 'PATCH', { documents: 'book' })).status, 400);
  const pinned = await mine('/projects/novel/sessions/main/documents', 'PATCH', { documents: [created.body.id] });
  assert.equal(pinned.status, 200);
  assert.deepEqual(pinned.body.projects.novel.sessions.find(session => session.id === 'main').documents, [created.body.id]);
  const auto = await mine('/projects/novel/sessions/main/documents', 'PATCH', { documents: null });
  assert.deepEqual(auto.body.projects.novel.sessions.find(session => session.id === 'main').documents, []);
  // The catalog reaches the snapshot for the planner prompt and the composer chips;
  // the built-in book joins it, works from other workspaces stay invisible.
  assert.deepEqual(auto.body.novel.books.map(book => book.title), ['凡人修仙传', '玄鉴仙族']);
  const builtinPin = await mine('/projects/novel/sessions/main/documents', 'PATCH', { documents: ['builtin'] });
  assert.deepEqual(builtinPin.body.projects.novel.sessions.find(session => session.id === 'main').documents, ['builtin']);
});

test('decodeNovelText：UTF-8 去 BOM，GBK 回退', () => {
  assert.deepEqual(decodeNovelText(Buffer.from('\uFEFF第一章 起', 'utf8')), { text: '第一章 起', charset: 'UTF-8' });
  // GBK 字节：第一章 = B5DA D2BB D5C2，测试 = B2E2 CAD4；按 UTF-8 解码必然出替换字符。
  const gbk = Buffer.from([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xb2, 0xe2, 0xca, 0xd4]);
  assert.deepEqual(decodeNovelText(gbk), { text: '第一章 测试', charset: 'GB18030' });
});

test('「第一回合」不算章节标题，无分隔符的「第X章」仍识别', () => {
  const chapters = parseChapters(['第一章 起', '正文一。', '第一回合交手，两人势均力敌。', '第1746章三魂归位！', '正文二。'].join('\n'));
  assert.deepEqual(chapters.map(chapter => chapter.label), ['第一章', '第1746章']);
  assert.equal(chapters[1].title, '三魂归位！');
});
