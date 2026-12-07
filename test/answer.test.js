import test from 'node:test';
import assert from 'node:assert/strict';
import { answerHtml } from '../app/answer.js';

const button = (id, turn, project) => `<button type="button" class="citation" data-citation="${id}" data-citation-turn="${turn}" data-citation-project="${project}" aria-label="查看 ${id} 的原文出处">${id}</button>`;

test('citations become buttons only when the turn retrieved that evidence', () => {
  const turn = { id: 'turn-1', evidence: [{ id: 'A-01' }, { id: 'U-1a2b3c4d-v3-2' }] };
  assert.equal(answerHtml('独立小袋 [A-01] 适合携带 [A-99]。', turn, 'brand'),
    `独立小袋 ${button('A-01', 'turn-1', 'brand')} 适合携带 [A-99]。`);
  // A citation at either end of the answer, several in a row, and an answer without any.
  assert.equal(answerHtml('[U-1a2b3c4d-v3-2]开头，中间[A-01][A-01]，结尾[A-01]', turn, 'brand'),
    `${button('U-1a2b3c4d-v3-2', 'turn-1', 'brand')}开头，中间${button('A-01', 'turn-1', 'brand')}${button('A-01', 'turn-1', 'brand')}，结尾${button('A-01', 'turn-1', 'brand')}`);
  assert.equal(answerHtml('没有引用', turn, 'brand'), '没有引用');
  assert.equal(answerHtml('旧对话没有证据', { id: 'old' }, 'brand'), '旧对话没有证据');
});

test('each project recognises only its own citations, and answer text is escaped', () => {
  const turn = { id: 't"1', evidence: [{ id: 'N12' }, { id: 'A-01' }] };
  // Dropped-text regression: every character of the answer must appear exactly once.
  const html = answerHtml('<b>原文 [N12] 不是 [A-01]，也 & 不是 [N99]。</b>', turn, 'novel');
  assert.equal(html, '&lt;b&gt;原文 ' + button('N12', 't&quot;1', 'novel') + ' 不是 [A-01]，也 &amp; 不是 [N99]。&lt;/b&gt;');
  assert.ok(answerHtml('原文 [A-01]', turn, 'brand').includes('data-citation="A-01"'));
});
