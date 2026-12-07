import { answerHtml } from './answer.js';
import { parseWorkspaceRoute, workspacePath } from './workspace-routes.js';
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
let novelSending = false;
let changingModels = false;
const activeSessions = { brand: 'main', novel: 'main' };
const expandedWorkspaces = new Set(['brand', 'novel']);
const draftsBySession = new Map();
let activeProject = 'brand';
let activeView = 'chat';
const projectLabels = { brand: '品牌运营', novel: '小说研究' };
const providerNames = { deepseek: 'DeepSeek', openai: 'OpenAI' };
let authStatus;
let registering = false;
let hideNotice;
let adminState;
let adminSkills = [];
let rejecting;

async function api(path, method = 'GET', data, headers = {}) {
  const response = await fetch('/api' + path, {
    method, headers: { ...headers, ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }) },
    body: method === 'GET' ? undefined : JSON.stringify(data ?? {}),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith('/auth/')) location.reload();
    throw new Error(result.error || '请求失败。');
  }
  return result;
}
// Consumes an SSE response, dispatching (eventType, data) pairs to onEvent.
async function apiStream(path, body, onEvent) {
  const response = await fetch('/api' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, stream: true }),
  });
  if (!response.ok || !response.body) {
    const result = await response.json().catch(() => ({}));
    if (response.status === 401) location.reload();
    throw new Error(result.error || '请求失败。');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split;
    while ((split = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const type = frame.match(/^event: (.+)$/m)?.[1] ?? 'message';
      const data = frame.match(/^data: (.+)$/m)?.[1];
      if (data) onEvent(type, JSON.parse(data));
    }
  }
}
// A live placeholder turn with a stage line and a streaming answer bubble.
function startLiveTurn(project, message, initialStage = '处理中…') {
  const host = byId(project === 'novel' ? 'novel-turns' : 'turns');
  const article = document.createElement('article');
  article.className = 'turn live-turn';
  article.innerHTML = `<div class="bubble user"><small>你</small>${escape(message)}</div>
    <div class="bubble assistant"><small>ANC Agent · <span class="live-stage">${escape(initialStage)}</span></small><span class="live-text"></span></div>`;
  host.appendChild(article);
  article.scrollIntoView({ block: 'nearest' });
  return {
    node: article,
    stage(label) {
      article.querySelector('.live-stage').textContent = label;
      article.scrollIntoView({ block: 'nearest' });
    },
    delta(text) {
      article.querySelector('.live-text').append(text);
      article.scrollIntoView({ block: 'nearest' });
    },
    reset() { article.querySelector('.live-text').textContent = ''; },
    fail() { article.remove(); },
  };
}
const toolLabel = data => {
  const names = { brand_search: '检索品牌资料', find_creators: '查找达人及作品', summarize_sentiment: '读取舆情样例', draft_skill: '生成 Skill 草稿', novel_search: '检索小说原文' };
  const label = names[data.name] ?? data.name;
  const queries = data.args?.queries;
  return queries ? `${label}：${queries.join(' / ')}` : label;
};
function notice(message) {
  const element = byId('settings-dialog').open ? byId('settings-notice') : byId('notice');
  byId('settings-notice').hidden = true;
  byId('notice').hidden = true;
  clearTimeout(hideNotice);
  element.textContent = message;
  element.hidden = false;
  hideNotice = setTimeout(() => { element.hidden = true; }, 4200);
}
function sidebar(open) {
  byId('workspace').classList.toggle('drawer-open', open);
  byId('sidebar-toggle').setAttribute('aria-expanded', String(open));
  byId('sidebar-scrim').hidden = !open;
}
function show(tab, { replace = false } = {}) {
  activeView = tab;
  if (['chat', 'handoff'].includes(tab)) activeProject = 'brand';
  byId('workspace').dataset.view = tab;
  document.querySelectorAll('.panel').forEach(panel => { panel.hidden = panel.id !== tab; });
  byId('inspector').hidden = tab !== 'chat';
  const path = workspacePath(tab, activeProject, activeSessions[activeProject]);
  if (path !== location.pathname || location.hash) {
    const url = path + location.search;
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
  }
  if (state) {
    renderHeader();
    renderNavigation();
  }
  sidebar(false);
  if (tab === 'knowledge') refreshKnowledge();
  if (tab === 'skills') void refreshSkillLibrary().catch(error => notice(error.message));
}
function draftField(project) {
  return byId(project === 'novel' ? 'novel-message' : 'message');
}
function draftKey(project, id = activeSessions[project]) {
  return project + ':' + id;
}
function openConversation(project, sessionId = activeSessions[project], options) {
  const config = state.projects[project];
  if (!config?.sessions.some(session => session.id === sessionId)) return;
  draftsBySession.set(draftKey(activeProject), draftField(activeProject).value);
  if (project !== activeProject || activeSessions[project] !== sessionId) {
    inspected = undefined;
    if (project === 'brand') selectSkill('');
    else byId('novel-skill-select').value = '';
  }
  activeProject = project;
  activeSessions[project] = sessionId;
  expandedWorkspaces.add(project);
  draftField(project).value = draftsBySession.get(draftKey(project)) ?? '';
  show(project === 'novel' ? 'novel' : 'chat', options);
  render();
}
function restoreRoute() {
  const route = (location.hash && parseWorkspaceRoute(location.hash.slice(1), { legacy: true }))
    || parseWorkspaceRoute(location.pathname.slice(1));
  const { project, sessionId, tab = 'chat', settings } = route ?? {};
  const options = { replace: true };
  if (project && state.projects[project]) {
    const exists = state.projects[project].sessions.some(session => session.id === sessionId);
    return openConversation(project, exists ? sessionId : 'main', options);
  }
  if (tab === 'chat') openConversation('brand', 'main', options);
  else show(tab, options);
  if (settings) openSettings('settings-models');
}
function openSettings(section = 'settings-models') {
  const dialog = byId('settings-dialog');
  if (dialog.open) return;
  sidebar(false);
  selectSettings(section);
  dialog.showModal();
  // The runtime probe answers on the next /state after being asked; nudge it once.
  if (state?.host?.ollamaModels.length) {
    setTimeout(async () => {
      if (!dialog.open || changingModels || sending || novelSending) return;
      try { state = await api('/state'); render(); } catch { /* keep the last known state */ }
    }, 1500);
  }
}
function selectSettings(id) {
  const entry = document.querySelector(`[data-settings-section="${id}"]`);
  if (!entry || entry.hidden) return;
  document.querySelectorAll('.settings-pane').forEach(pane => { pane.hidden = pane.id !== id; });
  document.querySelectorAll('[data-settings-section]').forEach(button => {
    const selected = button === entry;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  byId('settings-section-title').textContent = entry.textContent;
  if (id === 'settings-admin') void refreshAdmin().catch(error => notice(error.message));
}
const materialCatalog = { brand: null, novel: null };
const materialQueries = { brand: '', novel: '' };
const materialErrors = { brand: '', novel: '' };
let materialTab = 'brand';
let chapterPage = 0;
let materialReader;
const chapterPageSize = 20;
// Imported works live in their own library; null selects the built-in book.
let novelWorks = null;
let novelWork;
const novelChapterCatalog = new Map();
const novelWorkErrors = new Map();
const novelPolls = new Map();
let novelVersionTarget;

const workKey = id => 'work:' + id;
const chapterLabel = chapter => chapter.label && chapter.title && chapter.title !== chapter.label
  ? `${chapter.label} ${chapter.title}` : (chapter.title ?? chapter.label);

function statusChip(work) {
  if (work.status === 'ready') return `<span class="chip">可阅读 · ${work.chapterCount} 章</span>`;
  if (work.status === 'failed') return '<span class="chip">导入失败</span>';
  return `<span class="chip">索引中 · ${escape(work.stage || '排队中')}</span>`;
}
function renderNovelWorks() {
  const container = byId('novel-works');
  if (novelWorks === null) {
    container.hidden = true;
    byId('novel-import').hidden = true;
    return;
  }
  container.hidden = false;
  byId('novel-import').hidden = false;
  const cards = [];
  if (materialCatalog.novel) {
    cards.push(`<article class="card"><strong>凡人修仙传</strong> <span class="chip">内置</span>
      <p>${materialCatalog.novel.length} 章 · 会话检索可用</p>
      <div class="row-actions"><button type="button" class="secondary" data-novel-work="builtin"
        ${novelWork ? '' : 'aria-pressed="true"'}>阅读章节</button></div></article>`);
  }
  for (const work of novelWorks) {
    const active = novelWork?.id === work.id;
    cards.push(`<article class="card"><strong>${escape(work.title)}</strong> ${statusChip(work)}
      ${work.error ? `<p>${escape(work.error)}</p>` : ''}
      <div class="row-actions">
        <button type="button" class="secondary" data-novel-work="${escape(work.id)}"
          ${work.status === 'ready' ? '' : 'disabled'}${active ? ' aria-pressed="true"' : ''}>阅读章节</button>
        <button type="button" class="secondary" data-novel-version="${escape(work.id)}">上传新版本</button>
      </div></article>`);
  }
  container.innerHTML = cards.join('') || '<p class="muted">还没有导入的作品。上传一个 TXT 开始建立索引。</p>';
}
function renderNovelChapters() {
  const key = novelWork ? workKey(novelWork.id) : 'novel';
  byId('novel-chapter-heading').textContent = novelWork ? `${novelWork.title} · 章节` : '章节';
  const rows = materialCatalog.novel && !novelWork ? materialCatalog.novel : novelChapterCatalog.get(key);
  const error = novelWork ? novelWorkErrors.get(key) : materialErrors.novel;
  const search = byId('materials-search');
  search.disabled = !rows;
  byId('chapter-pages').hidden = true;
  if (!rows || error) {
    byId('materials-status').textContent = '';
    byId('chapter-list').innerHTML = `<p class="muted">${escape(error || '正在读取章节…')}</p>`;
    return;
  }
  const query = materialQueries.novel.trim().normalize('NFKC').toLowerCase();
  const chapterNumber = query.match(/^(?:第\s*)?(\d+)(?:\s*章)?$/)?.[1];
  const matches = rows.filter(chapter => chapterNumber
    ? (chapter.number ?? chapter.ordinal) === Number(chapterNumber)
    : chapterLabel(chapter).toLowerCase().includes(query));
  byId('materials-status').textContent = query ? `找到 ${matches.length} 章` : `${rows.length} 章已入库`;
  if (!matches.length) {
    byId('chapter-list').innerHTML = '<p class="muted">没有匹配的章节。</p>';
    return;
  }
  const pages = Math.ceil(matches.length / chapterPageSize);
  chapterPage = Math.min(chapterPage, pages - 1);
  const attribute = novelWork ? 'data-read-work-chapter' : 'data-read-chapter';
  byId('chapter-list').innerHTML = matches.slice(chapterPage * chapterPageSize, (chapterPage + 1) * chapterPageSize)
    .map(chapter => `<button type="button" class="material-row" ${attribute}="${escape(String(novelWork ? chapter.ordinal : chapter.number))}">
      <span>${escape(novelWork ? chapterLabel(chapter) : chapter.title)}</span><span class="material-row-action" aria-hidden="true">阅读 ›</span></button>`).join('');
  byId('chapter-pages').hidden = pages === 1;
  byId('chapter-page-number').textContent = `${chapterPage + 1} / ${pages}`;
  byId('chapter-list-prev').disabled = chapterPage === 0;
  byId('chapter-list-next').disabled = chapterPage + 1 === pages;
}

function renderMaterials() {
  const isNovelWorkbench = activeProject === 'novel';
  if (!isNovelWorkbench && materialTab === 'novel') materialTab = 'brand';
  const tabsBar = document.querySelector('.materials-tabs');
  if (tabsBar) tabsBar.hidden = !isNovelWorkbench;
  const novel = materialTab === 'novel';
  byId('brand-materials').hidden = novel;
  byId('novel-materials').hidden = !novel;
  document.querySelectorAll('[data-materials]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.materials === materialTab));
  });
  if (!novel) {
    const list = byId('knowledge-list');
    const status = byId('materials-status');
    const rows = materialCatalog.brand;
    const error = materialErrors.brand;
    byId('materials-search').placeholder = '搜索标题、产品或资料 ID';
    byId('materials-search').disabled = !rows;
    if (!rows || error) {
      status.textContent = '';
      list.innerHTML = `<p class="muted">${escape(error || '正在读取资料…')}</p>`;
      return;
    }
    const query = materialQueries.brand.trim().normalize('NFKC').toLowerCase();
    const matches = rows.filter(item => [item.title, item.key, item.product === 'daily' ? '常备款' : '家庭款']
      .some(value => value.toLowerCase().includes(query)));
    status.textContent = query ? `找到 ${matches.length} 份资料` : `${rows.length} 份资料`;
    list.innerHTML = matches.map(doc => `<button type="button" class="material-row" data-read-document="${rows.indexOf(doc)}">
      <span><strong>${escape(doc.title)}</strong><small>${doc.product === 'daily' ? '常备款' : '家庭款'} ·
        ${doc.format === 'pdf' ? `PDF · ${doc.pages} 页` : '文本'} · v${doc.version}</small></span>
      <span class="material-row-action" aria-hidden="true">阅读 ›</span></button>`).join('') ||
      '<p class="muted">没有匹配的资料。</p>';
    return;
  }
  byId('materials-search').placeholder = '搜索章号或章名';
  renderNovelWorks();
  renderNovelChapters();
}
async function refreshKnowledge(tab = materialTab) {
  materialErrors[tab] = '';
  renderMaterials();
  try {
    if (tab === 'novel') {
      const [builtin, works] = await Promise.all([
        api('/knowledge/novel/chapters').catch(error => { materialErrors.novel = error.message; return null; }),
        api('/knowledge/novel/works').catch(() => null),
      ]);
      if (builtin) materialCatalog.novel = builtin;
      novelWorks = works ?? null;
    } else {
      materialCatalog[tab] = await api('/knowledge/documents');
    }
  } catch (error) {
    materialErrors[tab] = error.message;
  }
  if (tab === materialTab) renderMaterials();
}
async function openNovelWork(id) {
  chapterPage = 0;
  if (id === 'builtin' || !id) {
    novelWork = undefined;
    renderMaterials();
    return;
  }
  const info = novelWorks?.find(work => work.id === id);
  novelWork = { id, title: info?.title ?? '作品' };
  const key = workKey(id);
  renderMaterials();
  if (novelChapterCatalog.has(key)) return;
  try {
    const detail = await api('/knowledge/novel/works/' + id);
    novelChapterCatalog.set(key, detail.chapters ?? []);
    if (novelWork?.id === id) renderMaterials();
  } catch (error) {
    novelWorkErrors.set(key, error.message);
    if (novelWork?.id === id) renderMaterials();
  }
}
// Imported works finish in the background, so poll until the job settles.
function pollNovelWork(id) {
  clearTimeout(novelPolls.get(id));
  const timer = setTimeout(async () => {
    novelPolls.delete(id);
    try {
      const detail = await api('/knowledge/novel/works/' + id);
      const index = novelWorks?.findIndex(work => work.id === id) ?? -1;
      if (index !== -1) {
        const { chapters, ...work } = detail;
        novelWorks[index] = work;
        if (work.status === 'ready') novelChapterCatalog.set(workKey(id), chapters ?? []);
        if (work.status === 'ready' || work.status === 'failed') {
          if (materialTab === 'novel') renderMaterials();
          return;
        }
      }
      if (materialTab === 'novel') renderMaterials();
      pollNovelWork(id);
    } catch { /* the tab will refresh the list on its next open */ }
  }, 1500);
  novelPolls.set(id, timer);
}

async function readMaterial(kind, position, doc) {
  const dialog = byId('material-reader');
  const body = byId('material-reader-text');
  const previous = byId('material-reader-prev');
  const next = byId('material-reader-next');
  const work = kind === 'work';
  const novel = kind === 'novel';
  const current = { kind, position, doc };
  materialReader = current;
  previous.disabled = next.disabled = true;
  previous.textContent = novel || work ? '上一章' : '上一页';
  next.textContent = novel || work ? '下一章' : '下一页';
  byId('material-reader-title').textContent = novel ? '《凡人修仙传》' : doc?.title ?? '';
  byId('material-reader-meta').textContent = '';
  body.textContent = '正在读取正文…';
  if (!dialog.open) dialog.showModal();
  try {
    const route = novel ? `/knowledge/novel/chapters/${position}`
      : work ? `/knowledge/novel/works/${doc.workId}/chapters/${typeof position === 'object' ? position.ordinal : position}`
        : `/knowledge/documents/${doc.product}/${encodeURIComponent(doc.key)}/pages/${position}`;
    const result = await api(route);
    if (materialReader !== current || !dialog.open) return;
    byId('material-reader-title').textContent = novel ? '《凡人修仙传》' : work ? result.work.title : result.title;
    byId('material-reader-meta').textContent = work
      ? chapterLabel(result)
      : novel ? '《凡人修仙传》'
        : result.format === 'pdf' ? `第 ${result.page} / ${result.pages} 页 · 提取文本` : '';
    body.textContent = result.text || '本页没有可预览的文字。';
    body.scrollTop = 0;
    if (work) {
      current.previous = result.previous ?? undefined;
      current.next = result.next ?? undefined;
    } else {
      current.previous = novel ? result.previous : result.page > 1 ? result.page - 1 : undefined;
      current.next = novel ? result.next : result.page < result.pages ? result.page + 1 : undefined;
    }
    previous.disabled = !current.previous;
    next.disabled = !current.next;
  } catch (error) {
    if (materialReader === current && dialog.open) body.textContent = error.message;
  }
}
// innerHTML rebuilds close every <details>; carry their open state across a render.
function withOpenDetails(render) {
  const open = new Set([...document.querySelectorAll('details[open][data-key]')].map(node => node.dataset.key));
  render();
  for (const node of document.querySelectorAll('details[data-key]')) node.open = open.has(node.dataset.key);
}
function revealDetails(key) {
  const node = document.querySelector(`details[data-key="${CSS.escape(key)}"]`);
  if (!node) return;
  for (const parent of document.querySelectorAll('details')) {
    if (parent.contains(node)) parent.open = true;
  }
  node.open = true;
  node.scrollIntoView({ block: 'nearest' });
}
function renderTurns() {
  const turns = sessionTurns('brand');
  byId('turns').innerHTML = turns.length ? turns.map(turn => `
    <article class="turn">
      <div class="bubble user"><small>你</small>${escape(turn.message)}</div>
      <div class="bubble assistant"><small>ANC Agent · ${escape(turn.skill.name)} v${turn.skill.version}${modelBadge(turn)}</small>${answerHtml(turn.answer, turn, 'brand')}</div>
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
    ${turn.evidence.map(doc => `<details class="trace-card" data-key="trace:${escape(turn.id)}:${escape(doc.id)}"><summary>${escape(doc.id)} · ${escape(doc.title)}</summary>
      <p>${escape(doc.text)}</p><small>${escape(doc.source)} · v${doc.version} · ${doc.channels.map(escape).join(' / ')}</small></details>`).join('')}`;
}
function renderNovel() {
  withOpenDetails(() => {
    const novel = state.novel;
    if (!novel) return;
    byId('novel-scope').textContent = `《凡人修仙传》前 ${novel.chapters} 章`;
    byId('novel-turns').innerHTML = sessionTurns('novel').map(turn => {
      const searches = turn.trace.filter(entry => Array.isArray(entry.queries));
      const skills = turn.trace.filter(entry => entry.kind === 'skill');
      return `
      <article class="turn">
        <div class="bubble user"><small>你</small>${escape(turn.message)}</div>
        <div class="bubble assistant"><small>ANC Agent${modelBadge(turn)}</small>${answerHtml(turn.answer, turn, 'novel')}</div>
        <details class="trace-card" data-key="novel:${escape(turn.id)}:trace">
          <summary>运行记录 · ${searches.length} 次搜索 · ${turn.evidence.length} 段原文${skills.length ? ` · ${skills.length} 个 Skill` : ''}</summary>
          ${skills.map(skill => `<p><strong>加载 Skill</strong> · ${escape(skill.name)}${skill.version ? ` · ${skillVersion(skill)}` : ''}</p>`).join('')}
          ${turn.trace.filter(entry => entry.kind === 'scope').map(entry => `<p><strong>检索范围</strong> · ${escape(entry.label)}</p>`).join('')}
          ${searches.map(({ label, queries }, index) => `<p><strong>第 ${index + 1} 轮 · ${escape(label)}</strong> · ${queries.map(escape).join(' / ')}</p>`).join('')}
          ${turn.evidence.map(doc => `<details class="trace-card" data-key="novel:${escape(turn.id)}:${escape(doc.id)}"><summary>${escape(doc.id)} · ${escape(doc.title)}</summary>
            <p>${escape(doc.text)}</p><small>${escape(doc.source)}</small></details>`).join('')}
        </details>
      </article>`;
    }).join('');
  });
}
function projectTurns(project) {
  return project === 'novel' ? state.novel?.turns ?? [] : state.turns;
}
function sessionTurns(project) {
  return projectTurns(project).filter(turn => (turn.sessionId ?? 'main') === activeSessions[project]);
}
function sessionLabel(session, firstMessage) {
  return (/^会话 [0-9]+$/.test(session.name) || session.name === '历史会话' || session.id === 'main') && firstMessage
    ? firstMessage.trim().replace(/\s+/g, ' ')
    : session.name;
}
function renderNavigation() {
  const busy = changingModels || sending || novelSending;
  byId('new-session').disabled = busy;
  byId('workspace-tools').hidden = activeProject !== 'brand';
  for (const button of document.querySelectorAll('[data-tab]')) {
    const selected = activeView === button.dataset.tab;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  const visibleProjects = Object.entries(state.projects).filter(([project]) =>
    activeProject === 'novel' ? project === 'novel' : project === 'brand',
  );
  byId('workspace-groups').innerHTML = visibleProjects.map(([project, config]) => {
    const opened = expandedWorkspaces.has(project);
    const firstMessages = new Map();
    for (const turn of projectTurns(project)) {
      const id = turn.sessionId ?? 'main';
      if (!firstMessages.has(id)) firstMessages.set(id, turn.message);
    }
    return `<section class="workspace-group">
      <div class="workspace-row ${activeProject === project ? 'workspace-active' : ''}">
        <button type="button" class="workspace-toggle" data-toggle-workspace="${project}" aria-expanded="${opened}"
          aria-controls="sessions-${project}" aria-label="${escape(projectLabels[project])}会话列表"><span aria-hidden="true">${opened ? '▾' : '▸'}</span></button>
        <button type="button" class="workspace-name" data-workspace="${project}">${escape(projectLabels[project])}</button>
        <button type="button" class="workspace-add" data-new-session="${project}" aria-label="在${escape(projectLabels[project])}新建会话"
          ${busy ? 'disabled' : ''}>＋</button>
      </div>
      <ul class="session-list" id="sessions-${project}" ${opened ? '' : 'hidden'}>
        ${[...config.sessions].reverse().map(session => {
          const active = project === activeProject && session.id === activeSessions[project] && ['chat', 'novel'].includes(activeView);
          const label = escape(sessionLabel(session, firstMessages.get(session.id)));
          return `<li><button type="button" class="session-row${active ? ' active' : ''}" data-session="${escape(session.id)}"
            data-session-workspace="${project}" title="${label}"${active ? ' aria-current="page"' : ''}><span>${label}</span></button></li>`;
        }).join('')}
      </ul>
    </section>`;
  }).join('');
  for (const project of Object.keys(state.projects)) {
    const first = sessionTurns(project)[0]?.message;
    const title = sessionLabel(sessionFor(project), first);
    byId(project + '-title').textContent = title.length > 48 ? title.slice(0, 48) + '…' : title;
  }
  byId('novel-cloud-notice').hidden = !effectiveModel('novel')?.cloud;
}
function modelBadge(turn) {
  return turn.model ? ` · ${escape(turn.model.name)}` : '';
}
// Book scope chips for novel sessions: 自动选书 plus every indexed work.
function renderNovelBooks() {
  const scope = byId('novel-books');
  const books = state.novel?.books ?? [];
  scope.hidden = !books.length;
  if (!books.length) return;
  const pinned = sessionFor('novel')?.documents ?? [];
  scope.innerHTML = `<button type="button" class="suggest" data-novel-book="" aria-pressed="${!pinned.length}">自动选书</button>` +
    books.map(book => `<button type="button" class="suggest" data-novel-book="${escape(book.id)}"
      aria-pressed="${pinned.includes(book.id)}" title="${escape(book.title)} · ${book.chapters} 章">${escape(book.title)}</button>`).join('');
}
function sessionFor(project) {
  const sessions = state.projects[project]?.sessions ?? [];
  return sessions.find(session => session.id === activeSessions[project]) ?? sessions[0];
}
function effectiveModel(project) {
  const config = state.projects[project];
  return config?.models.find(model => model.key === (sessionFor(project)?.model ?? config.defaultModel));
}
function modelLabel(model) {
  if (!model) return '配置不可用';
  return `${model.name}${model.cloud ? ' · 云端' : ''}${model.available ? '' : ' · 未配置'}`;
}
function renderHeader() {
  byId('active-workspace-label').textContent = projectLabels[activeProject];
  byId('mode').textContent = modelLabel(effectiveModel(activeProject));
}
function modelOptions(project, selection) {
  return project.models.map(model => `<option value="${escape(model.key)}" ${model.key === selection ? 'selected' : ''}
    ${model.available ? '' : 'disabled'}>${escape(modelLabel(model))}</option>`).join('') +
    (selection && !project.models.some(model => model.key === selection) ? '<option selected disabled>已配置模型不可用</option>' : '');
}
// Machine and local-model runtime report for hybrid local/API deployments.
function renderHostCard() {
  const el = byId('host-status');
  const host = state.host;
  if (!host?.ollamaModels?.length) { el.hidden = true; return; }
  el.hidden = false;
  const machine = host.machine;
  const modelChips = host.ollamaModels.map(id => {
    const info = host.ollama?.models.find(model => model.id === id);
    if (!host.ollama?.reachable) return '<span class="chip">Ollama 未运行</span>';
    if (!info) return '';
    const state = !info.installed ? '未安装'
      : info.loaded ? (info.onGpu ? `已加载 GPU ${info.loadedGB} GB` : `已加载 ${info.loadedGB} GB（部分在 CPU）`)
      : '已安装，未加载';
    return `<span class="chip">${escape(id)} · ${state}${info.sizeGB && !info.fits ? ' · 内存可能不足' : ''}</span>`;
  }).join('');
  el.innerHTML = `<strong>运行环境</strong>
    <p>${escape(machine.cpu)} · ${machine.cores} 核 · 内存 ${machine.ramGB} GB</p>
    <div class="row-actions">${modelChips}</div>
    <p class="muted">向量索引在 CPU 上运行；本地对话模型由 Ollama 自动调度到 GPU。</p>`;
}
function renderModelSettings() {
  renderHostCard();
  const disabled = changingModels || sending || novelSending ? 'disabled' : '';
  byId('model-projects').innerHTML = Object.entries(state.projects).map(([id, project]) => {
    const serverDefault = project.models.find(model => model.key === project.serverDefault);
    const session = sessionFor(id);
    const inherited = project.models.find(model => model.key === project.defaultModel);
    const name = sessionLabel(session, sessionTurns(id)[0]?.message);
    return `<article class="card">
      <label>${escape(projectLabels[id])} · 工作区默认模型<select data-project-model="${id}" ${disabled}>
        ${modelOptions(project, project.defaultModel)}
      </select></label>
      <button type="button" class="secondary" data-reset-project="${id}" ${disabled}>恢复服务端默认</button>
      <p class="muted">服务端默认：${escape(modelLabel(serverDefault))}</p>
      <label>会话模型 · ${escape(name)}<select data-session-model="${id}" ${disabled}>
        <option value="" ${session.model === null ? 'selected' : ''}>继承工作区 · ${escape(modelLabel(inherited))}</option>
        ${modelOptions(project, session.model)}
      </select></label>
      ${id === 'novel' ? '<p class="muted">选择云端模型后，继承项目配置的会话会向该模型发送问题和相关原文。</p>' : ''}
    </article>`;
  }).join('');
  const catalog = new Map(Object.values(state.projects).flatMap(project => project.models).map(model => [model.key, model]));
  byId('model-catalog').innerHTML = [...catalog.values()].map(model => `<article class="card">
    <strong>${escape(modelLabel(model))}</strong>${!model.available && model.provider === 'deepseek'
      ? '<p class="muted">配置 API Key 后可使用。</p>' : ''}
  </article>`).join('');
}
function renderCredentials() {
  const entries = state.providerCredentials ?? [];
  byId('provider-settings-tab').hidden = entries.length === 0;
  byId('provider-credentials').innerHTML = entries.map(({ provider, updatedAt, validatedAt, validatedModel, serverConfigured }) => `
    <form class="card credential-form" data-provider="${provider}">
      <h3>${providerNames[provider]}</h3>
      <p class="muted">${updatedAt ? (validatedAt ? '已通过模型校验 · ' + escape(validatedModel) + ' · ' + escape(new Date(validatedAt).toLocaleString()) : '已保存，待校验') : serverConfigured ? '使用服务端 Key' : '未配置'}</p>
      <label>API Key<input type="password" name="apiKey" required minlength="8" maxlength="512"
        autocomplete="off" spellcheck="false" placeholder="${updatedAt ? '输入新 Key 以替换' : '输入 API Key'}"></label>
      <div class="row-actions">
        <button class="secondary" type="submit">校验并保存</button>
        ${updatedAt ? '<button class="secondary" type="button" data-validate-key>校验已保存的 Key</button><button class="quiet" type="button" data-remove-key>删除已保存的 Key</button>' : ''}
      </div>
    </form>`).join('');
}
async function updateModelConfig(action) {
  if (changingModels || sending || novelSending) return;
  changingModels = true;
  byId('identity').disabled = true;
  byId('logout').disabled = true;
  renderModelSettings();
  renderNavigation();
  try { await action(); }
  catch (error) { notice(error.message); }
  finally { changingModels = false; byId('identity').disabled = false; byId('logout').disabled = false; render(); }
}
const shareModes = { off: '关闭', manual: '仅手动调用', auto: '自动可选' };
const receivedSkills = project => state.publishedSkills.filter(skill => skill.project === project && skill.mode !== 'off' && !skill.disabled);
const skillVersion = skill => 'v' + escape(String(skill.version).slice(0, 8));
const sharedOption = skill => `<option value="${escape(skill.id)}">${escape(skill.name)} · ${skillVersion(skill)} · 全员共享</option>`;
function publicationMode(skill) {
  return `<label>调用方式<select data-publication-mode="${escape(skill.id)}"${skill.disabled ? ' disabled' : ''}>${Object.entries(shareModes).map(([value, label]) =>
    `<option value="${value}"${value === skill.mode ? ' selected' : ''}>${label}</option>`).join('')}</select></label>`;
}
async function refreshSkillLibrary() {
  const [snapshot, skills] = await Promise.all([api('/state'), state.account?.isAdmin ? api('/admin/skills') : []]);
  state = snapshot;
  adminSkills = skills;
  render();
}
function renderManagement() {
  withOpenDetails(() => {
    const query = byId('skill-filter').value.trim().toLowerCase();
    const inWorkbench = skill => activeProject === 'novel'
      ? skill.project === 'novel'
      : skill.project !== 'novel';
    const matches = skill => inWorkbench(skill) && [skill.name, skill.username, projectLabels[skill.project]].some(value => value?.toLowerCase().includes(query));
    const managed = state.account?.isAdmin ? adminSkills : state.skills;
    byId('skill-list').innerHTML = managed.filter(matches).map(skill => {
      const ownSkill = skill.project === undefined || (skill.project === 'brand' && skill.username === state.account?.username);
      const shared = state.publishedSkills.find(item => item.id === skill.publicationId);
      // Members ask the system admin to publish a version; the admin publishes directly instead.
      const request = ownSkill && !state.account?.isAdmin ? state.publicationRequests?.find(item => item.skillId === skill.id) : undefined;
      const adminActions = state.account?.isAdmin ? `
        <button type="button" class="secondary" data-skill-admin-action="toggle" data-skill-row="${adminSkills.indexOf(skill)}">${skill.disabled ? '恢复 Skill' : '停用 Skill'}</button>
        ${!skill.disabled && (!shared || shared.version !== String(skill.version)) ? `<button type="button" class="secondary" data-skill-admin-action="publish" data-skill-row="${adminSkills.indexOf(skill)}">${shared ? '发布新版本' : '设为全员共享'}</button>` : ''}
        ${shared ? `<button type="button" class="secondary" data-skill-admin-action="unpublish" data-skill-row="${adminSkills.indexOf(skill)}">取消共享</button>` : ''}` : '';
      return `<article class="card"><strong>${escape(skill.name)}</strong> <span class="chip">${skillVersion(skill)}</span>
      <span class="chip">${shared ? '全员共享' : skill.owner ? '私有' : skill.project === 'novel' ? '系统内置' : '工作区内置'}</span>
      ${skill.username ? `<span class="muted">${escape(skill.username)}</span>` : ''}${skill.disabled ? ' <span class="chip">已停用</span>' : ''}
      ${request?.status === 'pending' ? `<span class="chip">v${request.version} 待审核</span>` : ''}
      ${request?.status === 'rejected' ? `<p>v${request.version} 的发布申请已退回${request.reason ? `：${escape(request.reason)}` : ''}。</p>` : ''}
      <details data-key="skill:own:${escape(skill.id)}"><summary>查看 Skill 内容</summary><p>${escape(skill.instructions ?? skill.description)}</p></details>
      <div class="row-actions">
        ${ownSkill && !skill.disabled && skill.owner ? `<button class="secondary" data-edit="${escape(skill.id)}">编辑私有版本</button>` : ''}
        ${ownSkill && !skill.disabled && !skill.owner ? `<button class="secondary" data-fork="${escape(skill.id)}">复制为私有</button>` : ''}
        ${!state.account && !skill.owner ? `<button class="secondary" data-edit="${escape(skill.id)}">提交共享草案</button>` : ''}
        ${!state.account && skill.owner ? `<button class="secondary" data-propose="${escape(skill.id)}">申请发布</button>` : ''}
        ${state.account && !state.account.isAdmin && ownSkill && skill.owner && !skill.disabled && request?.status !== 'pending' ? `<button class="secondary" data-request="${escape(skill.id)}">申请全员共享</button>` : ''}
        ${adminActions}</div>${shared ? publicationMode(shared) : ''}</article>`;
    }).join('') || '<p class="muted">没有匹配的 Skill。</p>';
    byId('published-skill-section').hidden = !state.account || state.account.isAdmin;
    byId('published-skill-list').innerHTML = state.publishedSkills.filter(matches).map(skill => `
      <article class="card"><strong>${escape(skill.name)}</strong> <span class="chip">${skillVersion(skill)}</span>
      <p>${escape(projectLabels[skill.project])}${skill.disabled ? ' · 已停用' : ''}</p>
      <details data-key="skill:shared:${escape(skill.id)}"><summary>查看 Skill 内容</summary><p>${escape(skill.instructions ?? skill.description)}</p></details>
      ${publicationMode(skill)}</article>`).join('') || '<p class="muted">暂无全员共享的 Skill。</p>';
    byId('proposal-section').hidden = Boolean(state.account);
    byId('proposals').innerHTML = state.proposals.length ? state.proposals.map(proposal => `
      <article class="card"><strong>${escape(state.skills.find(skill => skill.id === proposal.targetId)?.name || proposal.targetId)}</strong>
      <p>基于 v${proposal.baseVersion} · ${escape(state.actors.find(actor => actor.id === proposal.actor)?.name)} · ${proposal.status === 'pending' ? '待发布' : `已发布 v${proposal.version}`}</p>
      ${proposal.changes.ranking ? `<p>排序：${proposal.before?.ranking ? `${rank(proposal.before.ranking)} → ` : ''}${rank(proposal.changes.ranking)}</p>` : ''}
      ${proposal.changes.instructions && proposal.changes.instructions !== proposal.before?.instructions ? `<details data-key="proposal:${escape(proposal.id)}"><summary>查看指令差异</summary><p>原指令：${escape(proposal.before?.instructions)}</p><p>新指令：${escape(proposal.changes.instructions)}</p></details>` : ''}
      ${proposal.status === 'pending' && state.actor.role === 'admin' ? `<button class="secondary" data-publish="${escape(proposal.id)}">发布共享版本</button>` : ''}</article>`).join('') : '<p class="muted">暂无发布草案。</p>';
    const count = state.proposals.filter(proposal => proposal.status === 'pending').length;
    byId('pending-count').textContent = state.account ? '' : count || '';
  });
}
function renderAdmin() {
  if (!adminState) return;
  withOpenDetails(() => {
    const query = byId('admin-filter').value.trim().toLowerCase();
    const matches = (...fields) => fields.some(field => String(field ?? '').toLowerCase().includes(query));
    byId('admin-requests').innerHTML = adminState.publicationRequests.filter(request => matches(request.name, request.username)).map(request => `
      <article class="card"><strong>${escape(request.name)}</strong> <span class="chip">v${request.version}</span>
      <span class="muted">${escape(request.username)} 申请发布到全员共享</span>
      <details data-key="request:${escape(request.id)}"><summary>查看 Skill 内容</summary><p>${escape(request.description)}</p><p>${escape(request.instructions)}</p></details>
      <div class="row-actions">
        <button type="button" class="secondary" data-decide-request="${escape(request.id)}" data-decide="approve">同意并发布</button>
        <button type="button" class="secondary" data-decide-request="${escape(request.id)}" data-decide="reject">退回</button>
      </div>
      <form class="reject-form" data-reject-form="${escape(request.id)}"${rejecting === request.id ? '' : ' hidden'}>
        <label><span class="sr">退回原因</span><input name="reason" maxlength="200" placeholder="退回原因会显示给申请人，可留空"></label>
        <button type="submit" class="secondary">确认退回</button>
      </form></article>`).join('') || '<p class="muted">暂无待审核的发布申请。</p>';
    byId('admin-users').innerHTML = adminState.users.filter(user => matches(user.username)).map(user => `
      <article class="card"><strong>${escape(user.username)}</strong>
      <p>${user.role === 'admin' ? '系统管理员' : user.disabled ? '已停用' : '使用中'}</p>
      ${user.role === 'admin' ? '' : `<button type="button" class="secondary" data-admin-user="${escape(user.id)}">${user.disabled ? '恢复账号' : '停用账号'}</button>`}</article>`).join('') || '<p class="muted">没有匹配的用户。</p>';
  });
}
async function refreshAdmin() {
  adminState = await api('/admin');
  renderAdmin();
}
function render() {
  withOpenDetails(() => {
    const currentSkill = byId('skill-select').value;
    const currentNovelSkill = byId('novel-skill-select').value;
    renderHeader();
    byId('demo-identity').hidden = Boolean(state.account);
    byId('identity').innerHTML = state.actors.map(actor => `<option value="${actor.id}">${escape(actor.name)} · ${actor.role === 'admin' ? '管理员' : '运营'}</option>`).join('');
    byId('identity').value = state.actor.id;
    byId('knowledge-import').hidden = state.actor.role !== 'admin';
    document.querySelector('[data-materials=novel]').hidden = !state.novel;
    const automaticOption = '<option value="">自动匹配 Skill</option>';
    byId('skill-select').innerHTML = automaticOption + state.skills.filter(skill => !skill.disabled).map(skill => `<option value="${escape(skill.id)}">${escape(skill.name)} · v${skill.version}</option>`).join('') + receivedSkills('brand').map(sharedOption).join('');
    selectSkill(currentSkill);
    const novelSelect = byId('novel-skill-select');
    const novelSkills = receivedSkills('novel');
    novelSelect.innerHTML = automaticOption + novelSkills.map(sharedOption).join('');
    novelSelect.hidden = !novelSkills.length;
    novelSelect.value = novelSkills.some(skill => skill.id === currentNovelSkill) ? currentNovelSkill : '';
  renderTurns();
  const turns = sessionTurns('brand');
  renderTrace(turns.find(turn => turn.id === inspected) || turns.at(-1));
  renderManagement();
  renderNovel();
  renderNovelBooks();
  renderNavigation();
    renderModelSettings();
    renderCredentials();
    byId('account-tools').hidden = !state.account;
    byId('account-name').textContent = state.account?.username ?? '';
    byId('admin-tab').hidden = !state.account?.isAdmin;
  });
}
function selectSkill(id, { focus = false } = {}) {
  const skill = state?.skills.find(item => item.id === id && !item.disabled) ?? receivedSkills('brand').find(item => item.id === id);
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
document.addEventListener('change', event => {
  if (!state) return;
  const { sessionModel, projectModel } = event.target.dataset;
  if (sessionModel) {
    const session = sessionFor(sessionModel);
    const model = event.target.value || null;
    void updateModelConfig(async () => {
      state = await api(`/projects/${sessionModel}/sessions/${session.id}/model`, 'PATCH', { model });
    });
  }
  if (projectModel) {
    const model = event.target.value;
    void updateModelConfig(async () => {
      state = await api(`/projects/${projectModel}/model`, 'PATCH', { model });
    });
  }
});
document.querySelectorAll('[data-tab]').forEach(button => button.addEventListener('click', () => show(button.dataset.tab)));
document.querySelectorAll('[data-settings-section]').forEach(button =>
  button.addEventListener('click', () => selectSettings(button.dataset.settingsSection)));
byId('open-settings').addEventListener('click', () => openSettings());
byId('admin-filter').addEventListener('input', renderAdmin);
// The reject reason is typed into the card itself, because embedded browsers do not offer window.prompt().
async function decidePublication(id, approve, reason = '') {
  const result = await api(`/admin/publication-requests/${id}/decide`, 'POST', { approve, reason: reason.trim() });
  adminState.publicationRequests = result.publicationRequests;
  rejecting = undefined;
  renderAdmin();
  if (approve) await refreshSkillLibrary();
  notice(approve ? '已发布全员共享版本。' : '已退回发布申请。');
}
byId('settings-admin').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || !adminState) return;
  const { adminUser, decideRequest } = button.dataset;
  if (!adminUser && !decideRequest) return;
  if (decideRequest && button.dataset.decide === 'reject') {
    rejecting = decideRequest;
    renderAdmin();
    byId('settings-admin').querySelector(`[data-reject-form="${CSS.escape(rejecting)}"] input`)?.focus();
    return;
  }
  button.disabled = true;
  try {
    if (adminUser) {
      const user = adminState.users.find(item => item.id === adminUser);
      await api(`/admin/users/${user.id}`, 'PATCH', { disabled: !user.disabled });
      await refreshAdmin();
      notice('已更新账号状态。');
    } else await decidePublication(decideRequest, true);
  } catch (error) { notice(error.message); }
  finally { button.disabled = false; }
});
byId('settings-admin').addEventListener('submit', async event => {
  const form = event.target.closest('[data-reject-form]');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button[type=submit]');
  button.disabled = true;
  try { await decidePublication(form.dataset.rejectForm, false, form.elements.reason.value); }
  catch (error) { notice(error.message); }
  finally { button.disabled = false; }
});
byId('skill-filter').addEventListener('input', renderManagement);
byId('skills').addEventListener('change', async event => {
  const select = event.target;
  if (!select.dataset.publicationMode) return;
  select.disabled = true;
  try {
    state.publishedSkills = await api(`/skills/publications/${select.dataset.publicationMode}/mode`, 'PATCH', { mode: select.value });
    notice('已更新 Skill 调用方式。');
  } catch (error) { notice(error.message); }
  finally { render(); }
});
byId('skill-list').addEventListener('click', async event => {
  const button = event.target.closest('[data-skill-admin-action]');
  if (!button) return;
  const { id, project, workspace, disabled, publicationId } = adminSkills[Number(button.dataset.skillRow)];
  const action = button.dataset.skillAdminAction;
  button.disabled = true;
  try {
    if (action === 'toggle') {
      await api('/admin/skills', 'PATCH', { id, project, workspace, disabled: !disabled });
    } else if (action === 'publish') {
      if (!window.confirm('发布后，所有登录用户都能查看并使用当前版本。')) return;
      await api('/admin/skills/publications', 'POST', { id, project, workspace });
    } else if (action === 'unpublish') {
      if (!window.confirm('取消后，其他用户将无法继续使用此共享版本。')) return;
      await api(`/admin/skills/publications/${publicationId}`, 'DELETE');
    }
    await refreshSkillLibrary();
    notice('已更新 Skill。');
  } catch (error) { notice(error.message); }
  finally { button.disabled = false; }
});
byId('close-settings').addEventListener('click', () => byId('settings-dialog').close());
byId('settings-dialog').addEventListener('close', () => {
  byId('settings-notice').hidden = true;
  for (const input of byId('provider-credentials').querySelectorAll('input[type="password"]')) input.value = '';
  if (byId('sidebar-toggle').getClientRects().length) byId('sidebar-toggle').focus();
  else byId('open-settings').focus();
});
byId('sidebar-toggle').addEventListener('click', () => sidebar(byId('sidebar-scrim').hidden));
byId('sidebar-scrim').addEventListener('click', () => { sidebar(false); byId('sidebar-toggle').focus(); });
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !byId('sidebar-scrim').hidden) {
    sidebar(false);
    byId('sidebar-toggle').focus();
  }
});
byId('new-session').addEventListener('click', () => newConversation(activeProject));
for (const event of ['hashchange', 'popstate']) {
  window.addEventListener(event, () => { if (state) restoreRoute(); });
}
byId('skill-select').addEventListener('change', event => selectSkill(event.target.value));
byId('remove-skill').addEventListener('click', () => selectSkill('', { focus: true }));
byId('identity').addEventListener('change', async event => {
  try {
    state = await api('/identity', 'POST', { id: event.target.value });
    activeSessions.brand = 'main';
    activeSessions.novel = 'main';
    draftsBySession.clear();
    show(activeProject === 'novel' ? 'novel' : 'chat', { replace: true });
    byId('skill-select').value = '';
    byId('message').value = '';
    byId('novel-message').value = '';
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
  if (!message || sending || novelSending || changingModels) return;
  const sessionId = activeSessions.brand;
  sending = true;
  renderModelSettings();
  renderNavigation();
  byId('send').disabled = true;
  byId('identity').disabled = true;
  byId('send').textContent = '处理中…';
  let live;
  try {
    let turn;
    await apiStream('/chat', { message, sessionId, skillId: byId('skill-select').value, product: byId('product-select').value }, (event, data) => {
      if (event === 'done') { turn = data; return; }
      if (event === 'error') throw new Error(data.message);
      if (!live) live = startLiveTurn('brand', message);
      if (event === 'stage') live.stage(data.label);
      else if (event === 'tool') live.stage(toolLabel(data));
      else if (event === 'delta') live.delta(data.text);
      else if (event === 'delta_reset') live.reset();
    });
    if (!turn) throw new Error('请求中断。');
    state.turns.push(turn);
    const key = draftKey('brand', sessionId);
    if (draftsBySession.get(key)?.trim() === message) draftsBySession.delete(key);
    if (activeSessions.brand === sessionId) {
      if (byId('message').value.trim() === message) byId('message').value = '';
      if (activeView === 'chat') inspected = turn.id;
    }
    render();
    if (activeSessions.brand === sessionId && activeView === 'chat') byId('turns').lastElementChild?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    live?.fail();
    notice(error.message);
  } finally {
    sending = false;
    renderModelSettings();
    renderNavigation();
    byId('send').disabled = false;
    byId('identity').disabled = false;
    byId('send').textContent = '发送';
  }
});
byId('novel-example').addEventListener('click', () => {
  byId('novel-message').value = '《凡人修仙传》是怎么逐步揭晓韩立的小瓶能力的？请拆解作者的写法，并给出两个可以迁移到原创故事的选项。';
  byId('novel-message').focus();
});
byId('novel-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = byId('novel-message');
  const message = input.value.trim();
  const button = byId('novel-send');
  if (!message || button.disabled || sending || changingModels) return;
  const sessionId = activeSessions.novel;
  novelSending = true;
  renderModelSettings();
  renderNavigation();
  button.disabled = true;
  byId('identity').disabled = true;
  button.textContent = '检索和阅读中…';
  let live;
  try {
    let turn;
    await apiStream('/novel/chat', { message, sessionId, skillId: byId('novel-skill-select').value }, (event, data) => {
      if (event === 'done') { turn = data; return; }
      if (event === 'error') throw new Error(data.message);
      if (!live) live = startLiveTurn('novel', message);
      if (event === 'stage') live.stage(data.label);
      else if (event === 'tool') live.stage(toolLabel(data));
      else if (event === 'delta') live.delta(data.text);
      else if (event === 'delta_reset') live.reset();
    });
    if (!turn) throw new Error('请求中断。');
    state.novel.turns.push(turn);
    const key = draftKey('novel', sessionId);
    if (draftsBySession.get(key)?.trim() === message) draftsBySession.delete(key);
    if (activeSessions.novel === sessionId && input.value.trim() === message) input.value = '';
    renderNovel();
    if (activeSessions.novel === sessionId && activeView === 'novel') byId('novel-turns').lastElementChild?.scrollIntoView({ block: 'nearest' });
  } catch (error) {
    live?.fail();
    notice(error.message);
  } finally {
    novelSending = false;
    renderModelSettings();
    renderNavigation();
    button.disabled = false;
    byId('identity').disabled = false;
    button.textContent = '发送';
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
function newConversation(project) {
  const config = state.projects[project];
  if (!config) return;
  void updateModelConfig(async () => {
    const session = await api(`/projects/${project}/sessions`, 'POST', { name: `会话 ${config.sessions.length + 1}` });
    config.sessions.push(session);
    openConversation(project, session.id);
    draftField(project).focus();
  });
}
document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || !state) return;
  const { inspect, draft, job, edit, fork, propose, publish, request, citation, skill, example, newSession, novelBook, resetProject, removeKey, validateKey, toggleWorkspace, workspace, session, sessionWorkspace } = button.dataset;
  try {
    if (novelBook !== undefined) {
      const active = sessionFor('novel');
      if (!active) return;
      const current = active.documents ?? [];
      const next = novelBook === '' ? [] : current.includes(novelBook) ? current.filter(item => item !== novelBook) : [...current, novelBook];
      void updateModelConfig(async () => {
        state = await api(`/projects/novel/sessions/${active.id}/documents`, 'PATCH', { documents: next.length ? next : null });
        notice(next.length ? `已锁定 ${next.length} 部作品。` : '已恢复自动选书。');
      });
    }
    if (request) {
      await api(`/skills/${request}/publication-requests`, 'POST');
      await refresh();
      notice('已提交发布申请，等待管理员审核。');
    }
    if (citation) {
      const project = button.dataset.citationProject;
      const turn = projectTurns(project).find(item => item.id === button.dataset.citationTurn);
      const doc = turn?.evidence.find(item => item.id === citation);
      // Turns recorded with a document key or chapter number open the reader; older ones open the evidence instead.
      if (project === 'brand' && doc?.key) void readMaterial('brand', doc.page, doc);
      else if (project === 'novel' && doc?.chapter !== undefined) void readMaterial('novel', doc.chapter);
      else if (project === 'brand' && doc) { renderTrace(turn); revealDetails(`trace:${turn.id}:${doc.id}`); }
      else if (doc) revealDetails(`novel:${turn.id}:${doc.id}`);
    }
    if (validateKey !== undefined) {
      if (changingModels || sending || novelSending) return;
      const { provider } = button.closest('[data-provider]').dataset;
      button.disabled = true;
      button.textContent = '正在校验…';
      void updateModelConfig(async () => {
        const check = await api(`/models/credentials/${provider}/validate`, 'POST', {});
        state = await api('/state');
        notice(`校验通过 · ${check.model}`);
      });
    }
    if (removeKey !== undefined) {
      const { provider } = button.closest('[data-provider]').dataset;
      void updateModelConfig(async () => {
        state = await api(`/models/credentials/${provider}`, 'PUT', { apiKey: null });
        notice('已删除已保存的 Key。');
      });
    }
    if (toggleWorkspace) {
      if (expandedWorkspaces.has(toggleWorkspace)) expandedWorkspaces.delete(toggleWorkspace);
      else expandedWorkspaces.add(toggleWorkspace);
      renderNavigation();
      document.querySelector(`[data-toggle-workspace="${toggleWorkspace}"]`)?.focus();
    }
    if (workspace) openConversation(workspace);
    if (session && sessionWorkspace) openConversation(sessionWorkspace, session);
    if (newSession) newConversation(newSession);
    if (resetProject) void updateModelConfig(async () => {
      state = await api(`/projects/${resetProject}/model`, 'PATCH', { model: null });
    });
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
byId('knowledge').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { materials, readChapter, readDocument, readWorkChapter, novelWork: selectWork, novelVersion } = button.dataset;
  if (materials) {
    materialTab = materials;
    byId('materials-search').value = materialQueries[materialTab];
    // Re-fetch on every entry so imports and finished indexes show up when returning.
    if (materialTab === 'novel' || !materialCatalog.brand) void refreshKnowledge(materialTab);
    else renderMaterials();
  }
  if (selectWork) void openNovelWork(selectWork === 'builtin' ? '' : selectWork);
  if (novelVersion) {
    novelVersionTarget = novelVersion;
    byId('novel-import').open = true;
    byId('novel-import-form').elements.title.value = novelWorks?.find(work => work.id === novelVersion)?.title ?? '';
    byId('novel-import-result').textContent = '将作为这部作品的新版本重新建立索引。';
    byId('novel-import-form').elements.title.focus();
  }
  if (readChapter) void readMaterial('novel', Number(readChapter));
  if (readWorkChapter) void readMaterial('work', Number(readWorkChapter), { workId: novelWork.id, title: novelWork.title });
  if (readDocument !== undefined) void readMaterial('brand', 1, materialCatalog.brand[Number(readDocument)]);
  if (button.id === 'chapter-list-prev' || button.id === 'chapter-list-next') {
    chapterPage += button.id === 'chapter-list-prev' ? -1 : 1;
    renderMaterials();
  }
});
byId('materials-search').addEventListener('input', event => {
  materialQueries[materialTab] = event.target.value;
  if (materialTab === 'novel') chapterPage = 0;
  renderMaterials();
});
byId('novel-import-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const output = byId('novel-import-result');
  const file = new FormData(form).get('file');
  if (!file.size || file.size > 20 * 1024 * 1024) {
    output.textContent = file.size ? 'TXT 需小于 20 MB。' : '请选择一个 TXT 文件。';
    return;
  }
  button.disabled = true;
  output.textContent = '正在上传…';
  try {
    const text = await file.text();
    const title = form.elements.title.value.trim() || file.name.replace(/\.txt$/i, '');
    const created = novelVersionTarget
      ? await api(`/knowledge/novel/works/${novelVersionTarget}/versions`, 'POST', { text })
      : await api('/knowledge/novel/works', 'POST', { title, text });
    output.textContent = '已提交，正在后台识别章节并建立索引…';
    form.reset();
    novelVersionTarget = undefined;
    if (novelWorks === null) await refreshKnowledge('novel');
    else {
      const works = await api('/knowledge/novel/works');
      novelWorks = works;
      renderMaterials();
    }
    pollNovelWork(created.id);
  } catch (error) {
    output.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
byId('material-reader-close').addEventListener('click', () => byId('material-reader').close());
byId('material-reader').addEventListener('close', () => { materialReader = undefined; });
for (const direction of ['previous', 'next']) {
  byId(direction === 'previous' ? 'material-reader-prev' : 'material-reader-next').addEventListener('click', () => {
    const { kind, doc } = materialReader;
    void readMaterial(kind, materialReader[direction], doc);
  });
}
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
    await refreshKnowledge('brand');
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
byId('provider-credentials').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  const { provider } = form.dataset;
  const apiKey = form.elements.apiKey.value.trim();
  if (!provider || !apiKey || changingModels || sending || novelSending) return;
  form.elements.apiKey.value = '';
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = '正在校验…';
  void updateModelConfig(async () => {
    state = await api(`/models/credentials/${provider}`, 'PUT', { apiKey });
    notice('模型校验通过，API Key 已加密保存。');
  });
});

function renderAccountForm() {
  byId('account-title').textContent = registering ? '注册账号' : '登录';
  byId('account-submit').textContent = registering ? '注册并登录' : '登录';
  byId('account-switch').textContent = registering ? '已有账号，返回登录' : '注册账号';
  byId('account-import').hidden = !registering || !authStatus?.canImport;
  byId('account-password').autocomplete = registering ? 'new-password' : 'current-password';
  // Signing in must still accept passwords created before the minimum existed.
  if (registering) byId('account-password').setAttribute('minlength', '8');
  else byId('account-password').removeAttribute('minlength');
  byId('account-hint').hidden = !registering;
  byId('account-message').textContent = '';
}
byId('account-switch').addEventListener('click', () => {
  registering = !registering;
  byId('account-password').value = '';
  renderAccountForm();
  byId('account-username').focus();
});
byId('account-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = byId('account-submit');
  const data = new FormData(form);
  button.disabled = true;
  byId('account-switch').disabled = true;
  try {
    await api(registering ? '/auth/register' : '/auth/login', 'POST', {
      username: data.get('username'), password: data.get('password'),
      importWorkspace: registering && authStatus?.canImport && data.get('importWorkspace') === 'on',
    });
    form.reset();
    await openWorkspace();
  } catch (error) { byId('account-message').textContent = error.message; }
  finally { button.disabled = false; byId('account-switch').disabled = false; }
});
byId('logout').addEventListener('click', async () => {
  const button = byId('logout');
  button.disabled = true;
  try {
    await api('/auth/logout', 'POST');
    location.reload();
  } catch (error) {
    notice(error.message);
    button.disabled = false;
  }
});
async function openWorkspace() {
  await refresh();
  byId('account-gate').hidden = true;
  byId('app-header').hidden = false;
  byId('workspace').hidden = false;
  restoreRoute();
}
async function initialize() {
  authStatus = await api('/auth/status');
  if (authStatus.enabled && !authStatus.username) {
    renderAccountForm();
    byId('account-gate').hidden = false;
    byId('account-username').focus();
  } else await openWorkspace();
}
initialize().catch(error => notice(error.message));
