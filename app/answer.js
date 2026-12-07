const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

// Answers stay plain text; a citation that matches retrieved evidence becomes a button to its source.
export function answerHtml(answer, turn, project) {
  const pattern = project === 'novel' ? /\[(N\d+)\]/g : /\[((?:A|B|U)-[0-9A-Za-z-]+)\]/g;
  const known = new Set((turn.evidence ?? []).map(doc => doc.id));
  let html = '';
  let last = 0;
  for (const match of answer.matchAll(pattern)) {
    const id = match[1];
    html += escapeHtml(answer.slice(last, match.index)) + (known.has(id)
      ? `<button type="button" class="citation" data-citation="${escapeHtml(id)}" data-citation-turn="${escapeHtml(turn.id)}" data-citation-project="${project}" aria-label="查看 ${escapeHtml(id)} 的原文出处">${escapeHtml(id)}</button>`
      : escapeHtml(match[0]));
    last = match.index + match[0].length;
  }
  return html + escapeHtml(answer.slice(last));
}
