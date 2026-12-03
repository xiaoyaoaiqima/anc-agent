const byId = id => document.getElementById(id);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const rank = value => value === 'hands-on' ? '近期实拍优先' : '互动表现优先';
const examples = {
  creators: { skill: 'creator-match', message: '我在为演示品牌 A 的常备款奶粉准备一轮小红书内容，目标人群是关注亲子出游和通勤收纳的家庭。请推荐 3 位达人，每位附一条近期作品依据和适合的内容体裁。卖点请引用品牌资料，并注明 PDF 页码（如有）。' },
  sentiment: { skill: 'sentiment', message: '我想复盘演示品牌 A 常备款奶粉的包装舆情。请把样例反馈按包装辨认和出行收纳分类，每个主题附一条反馈来源，区分用户表达和品牌资料能确认的事实。' },
  preference: { skill: 'creator-match', message: '以后给我筛演示品牌 A 常备款的达人，先看近期作品有没有真实使用实拍，再比较互动量。请整理一份可以复用的排序规则草稿，供我确认后保存。' },
};
let state;
let inspected;
let pendingEdit;
let jobKey;
let sending = false;
let hideNotice;

async function api(path, method = 'GET', data, headers = {}) {
  const response = await fetch('/api' + path, {
    method, headers: { ...headers, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败。');
  return result;
}
function notice(message) {
  const element = byId('notice');
  clearTimeout(hideNotice);
  element.textContent = message;
  element.hidden = false;
  hideNotice = setTimeout(() => { element.hidden = true; }, 3200);
}
function show(tab) {
  document.querySelectorAll('.panel').forEach(panel => { panel.hidden = panel.id !== tab; });
  document.querySelectorAll('[data-tab]').forEach(button => {
    button.classList.toggle('active', button.dataset.tab === tab);
    if (button.dataset.tab === tab) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  if (tab === 'knowledge') refreshKnowledge();
}
async function refreshKnowledge() {
  const list = byId('knowledge-list');
  list.innerHTML = '<p class="muted">正在读取知识库…</p>';
  try {
    const docs = await api('/knowledge/documents');
    list.innerHTML = docs.map(doc => `<article class="card"><strong>${escape(doc.title)}</strong>
      <span class="chip">v${doc.version}</span><span class="chip">${doc.format === 'pdf' ? 'PDF' : '文本'}</span>
      <p>${doc.product === 'daily' ? '常备款' : '家庭款'} · ${escape(doc.key)} · ${doc.pages} 页 · ${doc.chunks} 个向量块</p></article>`).join('');
  } catch (error) {
    list.innerHTML = `<p class="muted">${escape(error.message)}</p>`;
  }
}
function renderTurns() {
  byId('turns').innerHTML = state.turns.length ? state.turns.map(turn => `
    <article class="turn">
      <div class="bubble user"><small>你</small>${escape(turn.message)}</div>
      <div class="bubble assistant"><small>ANC Agent · ${escape(turn.skill.name)} v${turn.skill.version}</small>${escape(turn.answer)}</div>
      <div class="row-actions">
        <button class="secondary" data-inspect="${escape(turn.id)}">查看运行记录</button>
        ${turn.draft ? `<button class="secondary" data-draft="${escape(turn.id)}">查看规则草稿</button>` : ''}
        ${turn.suggested ? `<button class="secondary" data-job="${escape(turn.id)}">核对生文配置</button>` : ''}
      </div>
    </article>`).join('') : `<div class="empty"><strong>示例需求 · 达人匹配</strong><p>${escape(examples.creators.message)}</p><button type="button" class="secondary" data-example="creators">填入完整示例</button></div>`;
}
function renderTrace(turn) {
  inspected = turn?.id;
  byId('trace').innerHTML = !turn ? '<p class="muted">发起对话后，可在这里查看 Skill 版本、工具调用和引用来源。</p>' : `
    <div class="trace-card"><strong>${escape(turn.skill.name)}</strong><small>使用 v${turn.skill.version} · ${turn.trace.length} 次工具调用</small></div>
    ${turn.trace.map(({ label }) => `<div class="trace-card"><strong>${escape(label)}</strong></div>`).join('')}
    ${turn.evidence.map(doc => `<details class="trace-card"><summary>${escape(doc.id)} · ${escape(doc.title)}</summary>
      <p>${escape(doc.text)}</p><small>${escape(doc.source)} · v${doc.version} · ${doc.channels.map(escape).join(' / ')}</small></details>`).join('')}`;
}
function renderManagement() {
  byId('skill-list').innerHTML = state.skills.map(skill => `
    <article class="card"><strong>${escape(skill.name)}</strong> <span class="chip">v${skill.version}</span> <span class="chip">${skill.owner ? '私有' : '共享'}</span>
    <p>${escape(skill.instructions)}</p><p>${rank(skill.ranking)}${skill.forkedFrom ? ` · 来自共享 v${skill.forkedFrom.version}` : ''}</p>
    <div class="row-actions"><button class="secondary" data-edit="${escape(skill.id)}">${skill.owner ? '编辑私有版本' : '提交共享草案'}</button>
    ${!skill.owner ? `<button class="secondary" data-fork="${escape(skill.id)}">复制为私有</button>` : ''}
    ${skill.owner ? `<button class="secondary" data-propose="${escape(skill.id)}">申请发布</button>` : ''}</div></article>`).join('');
  byId('proposals').innerHTML = state.proposals.length ? state.proposals.map(proposal => `
    <article class="card"><strong>${escape(state.skills.find(skill => skill.id === proposal.targetId)?.name || proposal.targetId)}</strong>
    <p>基于 v${proposal.baseVersion} · ${escape(state.actors.find(actor => actor.id === proposal.actor)?.name)} · ${proposal.status === 'pending' ? '待发布' : `已发布 v${proposal.version}`}</p>
    ${proposal.changes.ranking ? `<p>排序：${proposal.before?.ranking ? `${rank(proposal.before.ranking)} → ` : ''}${rank(proposal.changes.ranking)}</p>` : ''}
    ${proposal.changes.instructions && proposal.changes.instructions !== proposal.before?.instructions ? `<details><summary>查看指令差异</summary><p>原指令：${escape(proposal.before?.instructions)}</p><p>新指令：${escape(proposal.changes.instructions)}</p></details>` : ''}
    ${proposal.status === 'pending' && state.actor.role === 'admin' ? `<button class="secondary" data-publish="${escape(proposal.id)}">发布共享版本</button>` : ''}</article>`).join('') : '<p class="muted">暂无发布草案。</p>';
  const count = state.proposals.filter(proposal => proposal.status === 'pending').length;
  byId('pending-count').textContent = count || '';
}
function render() {
  const currentSkill = byId('skill-select').value;
  byId('mode').textContent = state.mode === 'live' ? `实时模型 · ${state.model.id}` : '脚本模型 · 公开演示';
  byId('identity').innerHTML = state.actors.map(actor => `<option value="${actor.id}">${escape(actor.name)} · ${actor.role === 'admin' ? '管理员' : '运营'}</option>`).join('');
  byId('identity').value = state.actor.id;
  byId('knowledge-form').hidden = state.actor.role !== 'admin';
  byId('skill-select').innerHTML = '<option value="">自动匹配 Skill</option>' + state.skills.map(skill => `<option value="${escape(skill.id)}">${escape(skill.name)} · v${skill.version}</option>`).join('');
  selectSkill(currentSkill);
  renderTurns();
  renderTrace(state.turns.find(turn => turn.id === inspected) || state.turns.at(-1));
  renderManagement();
}
function selectSkill(id, { focus = false } = {}) {
  const skill = state?.skills.find(item => item.id === id);
  byId('skill-select').value = skill?.id || '';
  byId('selected-skill').hidden = !skill;
  byId('selected-skill-name').textContent = skill ? `${skill.name} · v${skill.version}` : '';
  document.querySelectorAll('[data-skill]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.skill === skill?.id));
  });
  if (focus) byId('message').focus();
}
async function refresh() {
  state = await api('/state');
  render();
}

function openEdit(skill, type, turn) {
  pendingEdit = { skill, type, turn };
  const form = byId('edit-form');
  form.elements.instructions.value = skill.instructions;
  form.elements.ranking.value = turn?.draft.ranking || skill.ranking;
  byId('edit-title').textContent = type === 'draft' ? '保存私有 Skill 草稿' : type === 'publish' ? '提交发布草案' : '编辑私有 Skill';
  byId('edit-submit').textContent = type === 'publish' ? '提交给管理员' : '保存私有版本';
  updateDiff();
  byId('edit-dialog').showModal();
}
function updateDiff() {
  if (!pendingEdit) return;
  const { skill } = pendingEdit;
  const { instructions, ranking } = byId('edit-form').elements;
  const notes = [];
  if (ranking.value !== skill.ranking) notes.push(`排序：${rank(skill.ranking)} → ${rank(ranking.value)}`);
  if (instructions.value !== skill.instructions) notes.push(`原指令：${skill.instructions}\n新指令：${instructions.value}`);
  byId('diff').textContent = notes.join('\n') || `基于 v${skill.version}，没有新的差异。`;
}
function fillJob(config) {
  const form = byId('job-form');
  for (const key of ['sellingPoint', 'persona', 'format']) form.elements[key].value = config[key] || '';
  for (const input of form.querySelectorAll('[name=creator]')) input.checked = config.creatorIds?.includes(input.value) ?? false;
  byId('receipt').textContent = '';
  jobKey = undefined;
}
document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => show(button.dataset.tab)));
byId('skill-select').addEventListener('change', event => selectSkill(event.target.value));
byId('remove-skill').addEventListener('click', () => selectSkill('', { focus: true }));
byId('identity').addEventListener('change', async event => {
  try {
    state = await api('/identity', 'POST', { id: event.target.value });
    byId('skill-select').value = '';
    byId('message').value = '';
    fillJob({});
    byId('knowledge-form').reset();
    byId('knowledge-result').textContent = '';
    inspected = undefined;
    render();
  } catch (error) { notice(error.message); render(); }
});
byId('chat-form').addEventListener('submit', async event => {
  event.preventDefault();
  const message = byId('message').value.trim();
  if (!message || sending) return;
  sending = true;
  byId('send').disabled = true;
  byId('identity').disabled = true;
  byId('send').textContent = '处理中…';
  try {
    const turn = await api('/chat', 'POST', { message, skillId: byId('skill-select').value, product: byId('product-select').value });
    state.turns.push(turn);
    byId('message').value = '';
    inspected = turn.id;
    render();
    byId('turns').lastElementChild?.scrollIntoView({ block: 'nearest' });
  } catch (error) { notice(error.message); }
  finally {
    sending = false;
    byId('send').disabled = false;
    byId('identity').disabled = false;
    byId('send').textContent = '发送';
  }
});
byId('close-edit').addEventListener('click', () => byId('edit-dialog').close());
byId('edit-form').addEventListener('input', updateDiff);
byId('edit-form').addEventListener('submit', async event => {
  event.preventDefault();
  const { skill, type, turn } = pendingEdit;
  const form = event.currentTarget;
  const changes = { instructions: form.elements.instructions.value, ranking: form.elements.ranking.value };
  byId('edit-submit').disabled = true;
  try {
    if (type === 'publish') {
      await api(`/skills/${skill.id}/proposals`, 'POST', { ...changes, baseVersion: skill.version });
      notice('已提交给管理员。');
    } else {
      const suffix = type === 'draft' ? '/save-draft' : '';
      const saved = await api(`/skills/${skill.id}${suffix}`, type === 'draft' ? 'POST' : 'PATCH', {
        ...changes, baseVersion: skill.version, sourceTurnId: turn?.id,
      });
      notice(`已保存私有版本 v${saved.version}。`);
    }
    byId('edit-dialog').close();
    await refresh();
  } catch (error) { notice(error.message); }
  finally { byId('edit-submit').disabled = false; }
});
document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || !state) return;
  const { inspect, draft, job, edit, fork, propose, publish, skill, example } = button.dataset;
  try {
    if (skill) selectSkill(skill, { focus: true });
    if (example) {
      const scenario = examples[example];
      byId('product-select').value = 'daily';
      byId('message').value = scenario.message;
      selectSkill(scenario.skill, { focus: true });
    }
    if (inspect) renderTrace(state.turns.find(turn => turn.id === inspect));
    if (draft) {
      const turn = state.turns.find(item => item.id === draft);
      const skill = state.skills.find(item => item.id === turn.draft.skillId);
      if (skill?.version !== turn.draft.baseVersion) throw new Error('草稿依据的版本已变化，请在对话中重新生成。');
      openEdit(skill, 'draft', turn);
    }
    if (job) {
      fillJob(state.turns.find(turn => turn.id === job).suggested);
      show('handoff');
    }
    if (edit || propose) {
      const skill = state.skills.find(item => item.id === (edit || propose));
      openEdit(skill, propose || !skill.owner ? 'publish' : 'edit');
    }
    if (fork) {
      await api(`/skills/${fork}/fork`, 'POST');
      await refresh();
      notice('已复制为私有 Skill。');
    }
    if (publish) {
      const result = await api(`/proposals/${publish}/publish`, 'POST');
      await refresh();
      notice(`共享版本 v${result.version} 已发布。`);
    }
  } catch (error) { notice(error.message); }
});
byId('job-form').addEventListener('input', () => { jobKey = undefined; });
byId('knowledge-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type=submit], button:not([type])');
  const output = byId('knowledge-result');
  button.disabled = true;
  output.textContent = '正在提取文字、计算 embedding 并写入索引…';
  try {
    const data = new FormData(form);
    const file = data.get('file');
    if (file.size > 2 * 1024 * 1024) throw new Error('PDF 需小于 2 MB。');
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('无法读取 PDF 文件。'));
      reader.readAsDataURL(file);
    });
    const result = await api('/knowledge/documents', 'POST', { title: data.get('title'), key: data.get('key'), product: data.get('product'), pdf: encoded });
    output.textContent = `${result.unchanged ? '该版本已存在' : '入库成功'} · v${result.version} · ${result.pages} 页 · ${result.chunks} 个向量块`;
    await refreshKnowledge();
  } catch (error) {
    output.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
byId('job-form').addEventListener('submit', async event => {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const payload = { sellingPoint: data.get('sellingPoint'), persona: data.get('persona'), format: data.get('format'),
    creatorIds: data.getAll('creator') };
  try {
    const result = await api('/mock/production/jobs', 'POST', payload, { 'Idempotency-Key': jobKey ||= crypto.randomUUID() });
    byId('receipt').textContent = `已接收 · 任务 ${result.id}`;
  } catch (error) { notice(error.message); }
});
refresh().catch(error => { byId('mode').textContent = '连接失败'; notice(error.message); });
