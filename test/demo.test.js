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
