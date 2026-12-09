import { createModelRuntime, registerOllama } from '../models.js';
import { embedTexts } from '../embedding.js';
import { AppError } from '../store.js';
import { buildChapterContext } from './context-builder.js';

const BRAINSTORM_SYSTEM = `你是「小说立项灵感策划 Skill」。你的任务是通过自然、有想象力的多轮对话，帮作者聊出抓人的书名、主角名、时代背景、金手指（含明确代价）与第一卷方向，解决作者灵感枯竭的问题。

每次回复请按以下三段格式输出（先自然对话，末尾依次附带 <choices> 和 <pitch> 两个结构化标签）：
1. 自然对话部分：像资深网文策划一样和作者碰撞——主动给 2-3 个有记忆点的方案，或顺着作者反馈细化细节。
2. 当需要作者做选择或拍板时（如选书名、选主角性格、选金手指代价、选第一卷走向），附带 <choices> JSON 块，让前端渲染为可一键点选的选项卡片：
<choices>
{
  "question": "当前请作者拍板的问题（20字内）",
  "options": [
    { "label": "选项标题（简短清晰）", "hint": "一句话卖点或差异（15字内）", "value": "点选后替作者发出的明确意图" }
  ]
}
</choices>
3. 末尾附带 <pitch> JSON 块，同步更新右侧结构化立项卡：
<pitch>
{
  "title": "当前最推荐的书名",
  "genre": "题材类型",
  "protagonist": "主角姓名、初始身份、性格与初始位置",
  "setting": "时代背景、世界环境与核心势力格局",
  "goldenFinger": "金手指能力、触发条件与明确代价/限制",
  "coreConflict": "第一卷核心冲突与开篇剧情方向",
  "hardRules": ["不可违背的硬约束1", "不可违背的硬约束2", "不可违背的硬约束3"]
}
</pitch>`;

const BIBLE_SYSTEM = `你是长篇小说立项与世界观策划助手。根据作者提供的作品名和核心构想，输出一份清晰、可执行、方便后续连续性校对的「作品设定卡」（Markdown 格式）。
必须严格包含以下 4 个一级/二级小节，内容精炼具体，避免空话：
## 一、世界与环境
（时代/世界观规则、核心势力或地理格局、修炼/力量/社会体系）
## 二、核心人设
（主角与 2-3 位核心配角的姓名、初始身份、初始境界/能力、性格底色与初始位置）
## 三、金手指与核心卖点
（主角独特优势的触发条件、能力边界、明确代价或限制，避免无敌崩坏）
## 四、不可违背的硬约束
（列出 3-5 条后续写作绝对不可违背的铁律，供审稿阶段校验）`;

const OUTLINE_SYSTEM = `你是长篇小说大纲策划助手。严格基于「已确认设定卡」和作者的剧情方向，规划第一部分的整体情节大纲，并拆解出前若干章的分章目标。
只返回严格合法的 JSON 对象，不要包含 Markdown 代码块或其他说明文字：
{
  "outlineMd": "第一部分整体情节大纲（Markdown，包含起承转合、核心冲突与埋设的伏笔）",
  "chapters": [
    { "ordinal": 1, "title": "章节标题", "goal": "本章核心事件、参与人物、结尾钩子（80-150字）" }
  ]
}
要求：
1. chapters 按 ordinal 从 1 开始连续编号，数量严格匹配作者要求的章数。
2. 所有人物、地名、境界与金手指机制必须严格遵守设定卡，不得自相矛盾。`;

const DRAFT_SYSTEM = `你是长篇小说写作助手。严格遵守「已确认设定卡」与「作品大纲与作者硬约束」，自然承接上一章结尾完成本章正文。
要求：
1. 只输出本章小说正文，不要输出任何前言、后记、解释或字数统计。
2. 大纲中尚未发生的未来事件不能写成已经发生；不得违背已确认的人物生死、地点、境界与物品归属。
3. 保持叙事连贯与人物语气一致。`;

const REVIEW_SYSTEM = `你是独立的小说连续性校对审稿人（与起草模型隔离）。请对照「已确认设定卡」「大纲硬约束」「前序章节」严格审查「本章草稿」。
只返回严格合法的 JSON 对象，不要包含 Markdown 代码块或其他说明文字：
{
  "ok": true或false,
  "summary": "60-120字本章剧情摘要（客观陈述已发生事件）",
  "blocking": [
    { "rule": "冲突类型（如人物生死/地点/境界/物品归属/时间线/硬约束）", "quote": "草稿中的具体原文片段", "evidence": "设定卡或前文依据", "detail": "冲突说明" }
  ],
  "advisory": [
    { "topic": "建议主题", "quote": "原文片段（可选）", "detail": "改进建议" }
  ]
}
判定标准：
- 仅当存在明确违背设定卡、大纲硬约束或前文事实的硬伤时才写入 blocking，并令 ok=false。
- 刻意留白、伏笔、角色对白中的谎言或文风润色建议写入 advisory，不要误判为 blocking。`;

export function parseReviewJson(raw) {
  const cleaned = String(raw ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const start = cleaned.indexOf('{');
  if (start !== -1) {
    for (let end = cleaned.lastIndexOf('}'); end > start; end = cleaned.lastIndexOf('}', end - 1)) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (parsed && typeof parsed === 'object') {
          const blocking = Array.isArray(parsed.blocking) ? parsed.blocking : [];
          const advisory = Array.isArray(parsed.advisory) ? parsed.advisory : [];
          return {
            ok: typeof parsed.ok === 'boolean' ? parsed.ok && blocking.length === 0 : blocking.length === 0,
            summary: typeof parsed.summary === 'string' ? parsed.summary.trim() : '',
            blocking,
            advisory,
          };
        }
      } catch { /* keep trimming */ }
    }
  }
  return {
    ok: false,
    summary: '',
    blocking: [{ rule: '审稿输出解析失败', quote: '', evidence: '', detail: '校对模型未返回合法 JSON，请人工复核本草稿。' }],
    advisory: [],
  };
}

function normalizeOptions(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(item => item && typeof item.label === 'string' && item.label.trim())
    .slice(0, 4)
    .map(item => {
      const label = item.label.trim();
      const hint = typeof item.hint === 'string' ? item.hint.trim() : '';
      const rawVal = typeof item.value === 'string' ? item.value : item.reply;
      const value = typeof rawVal === 'string' && rawVal.trim()
        ? rawVal.trim()
        : `我选择「${label}」，请顺着这个方向继续细化。`;
      return { label, hint, value };
    });
}

function extractFallbackPrompt(reply, primaryTitle) {
  const options = [];
  const seen = new Set();
  const pushOption = (label, hint, value) => {
    const key = label.replace(/^[《「“]|[》」”]$/g, '').trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    options.push({ label, hint, value });
  };
  for (const m of String(reply || '').matchAll(/^\s*[1-4][.、]\s*\*{0,2}([^*\n：:—-]{2,24})\*{0,2}(?:[：:—-]+\s*([^\n]{0,40}))?/gm)) {
    const label = m[1].trim();
    const hint = (m[2] || '').trim().replace(/\*{1,2}/g, '');
    pushOption(label, hint, `我选择「${label}」这个方向，请继续细化细节。`);
    if (options.length >= 3) break;
  }
  if (!options.length) {
    if (primaryTitle) {
      const clean = primaryTitle.replace(/^[《「“]|[》」”]$/g, '').trim();
      if (clean) pushOption(`《${clean}》`, '选择此方向继续细化', `我选《${clean}》这个方向，请继续细化设定。`);
    }
    for (const m of String(reply || '').matchAll(/《([^《》\n]{2,18})》/g)) {
      const clean = m[1].trim();
      pushOption(`《${clean}》`, '选择此方向继续细化', `我选《${clean}》这个方向，请继续细化设定。`);
      if (options.length >= 3) break;
    }
  }
  if (!options.length) return null;
  return { question: '选择一个方向继续（或直接在下方自由输入）', options: options.slice(0, 4) };
}

function extractTagJson(text, tag) {
  const regex = new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = regex.exec(text);
  if (!match) return { cleaned: text, parsed: null };
  const cleaned = text.replace(match[0], '').trim();
  const body = match[1].trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      return { cleaned, parsed: JSON.parse(body.slice(start, end + 1)) };
    } catch { /* ignore malformed json */ }
  }
  return { cleaned, parsed: null };
}

export function parseBrainstormResponse(raw) {
  let working = String(raw ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const choicesRes = extractTagJson(working, 'choices');
  working = choicesRes.cleaned;
  const pitchRes = extractTagJson(working, 'pitch');
  const reply = pitchRes.cleaned || '我们可以继续细化书名、主角和金手指设定。';

  let pitch = null;
  if (pitchRes.parsed && typeof pitchRes.parsed === 'object') {
    const p = pitchRes.parsed;
    pitch = {
      title: String(p.title || '').trim(),
      genre: String(p.genre || '').trim(),
      protagonist: String(p.protagonist || '').trim(),
      setting: String(p.setting || '').trim(),
      goldenFinger: String(p.goldenFinger || '').trim(),
      coreConflict: String(p.coreConflict || '').trim(),
      hardRules: Array.isArray(p.hardRules) ? p.hardRules.map(item => String(item).trim()).filter(Boolean) : [],
    };
  }

  let prompt = null;
  if (choicesRes.parsed && typeof choicesRes.parsed === 'object') {
    const options = normalizeOptions(choicesRes.parsed.options ?? choicesRes.parsed.choices);
    if (options.length) {
      prompt = {
        question: typeof choicesRes.parsed.question === 'string' && choicesRes.parsed.question.trim()
          ? choicesRes.parsed.question.trim()
          : '选择一个方向继续',
        options,
      };
    }
  } else if (pitchRes.parsed?.choices) {
    const options = normalizeOptions(pitchRes.parsed.choices);
    if (options.length) prompt = { question: '选择一个方向继续', options };
  }
  if (!prompt) {
    prompt = extractFallbackPrompt(reply, pitch?.title);
  }

  return { reply, prompt, pitch };
}

export function pitchToBibleMd(pitch) {
  if (!pitch) return '';
  const rules = (pitch.hardRules?.length ? pitch.hardRules : ['已确认死亡的角色不得在后续章节中活着出场。'])
    .map(rule => `- ${rule}`)
    .join('\n');
  return [
    '## 一、世界与环境',
    `- 题材：${pitch.genre || '长篇连载'}`,
    `- 时代与格局：${pitch.setting || '待补充'}`,
    '',
    '## 二、核心人设',
    `- 主角：${pitch.protagonist || '待补充'}`,
    '',
    '## 三、金手指与核心卖点',
    `- 机制与边界：${pitch.goldenFinger || '待补充'}`,
    '',
    '## 四、不可违背的硬约束',
    rules,
  ].join('\n');
}

function scriptedBrainstorm(messages) {
  const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
  const suspense = /悬疑|民国|当铺|诡异|破案/.test(lastUser);
  const customTitle = /书名(?:叫|定为|改成|用)[《「“]?([^》」”\s，。！？]{2,16})/.exec(lastUser)?.[1];
  const pitch = suspense ? {
    title: customTitle || '雾城第七当铺',
    genre: '民国悬疑奇幻',
    protagonist: '沈知微｜老城旧当铺学徒，冷静寡言、擅长察言观色，起始位于雾城老街七号当铺。',
    setting: '军阀割据、蒸汽与旧俗并存的架空雾城，明面帮派林立，暗处典当行维系着超自然契约秩序。',
    goldenFinger: '「映忆之眼」：触碰典当物可窥见原主留下的最后一幕记忆；代价是每次使用会短暂遗忘自己一段日常记忆。',
    coreConflict: '雨夜有人典当带血怀表，沈知微窥见命案真相却被幕后势力盯上，必须借当铺铁律周旋自保。',
    hardRules: ['窥见记忆后必须付出遗忘自身记忆的代价。', '当铺内不可直接动武，违者触发契约反噬。', '已死亡角色不得无理由复活出场。'],
    choices: [
      { label: `《${customTitle || '雾城第七当铺'}》`, hint: '当铺铁律 + 映忆破案', reply: `我选《${customTitle || '雾城第七当铺'}》，细化主角与掌柜的关系和第一案。` },
      { label: '《典忆录》', hint: '偏冷峻单元剧悬疑风', reply: '我选《典忆录》，把金手指的遗忘代价写得更狠一点。' },
      { label: '《雨夜契约行》', hint: '帮派势力博弈更重', reply: '我选《雨夜契约行》，突出雾城军阀与帮派暗战。' },
    ],
  } : {
    title: customTitle || '残钱问道',
    genre: '凡人流悬疑修仙',
    protagonist: '林砚｜青云外门药园杂役，克制谨慎、重利弊权衡，炼气二层，起始位于边陲青石药园。',
    setting: '灵气逐年枯竭的边陲修仙界，资源高度垄断于内门与世家，外门底层随时可能沦为试药耗材。',
    goldenFinger: '「三息残钱」：每日最多回溯三息时间，看清一次生死杀招；代价是每次动用折损三月寿元，且无法凭空涨修为。',
    coreConflict: '药园管事设局陷害林砚顶罪，他借残钱在绝境中反杀脱身、拿到内门凭证，并察觉灵脉枯竭背后隐藏更大阴谋。',
    hardRules: ['每日最多回溯三息且必损三月寿元。', '前三章内不得无代价越级碾压高阶修士。', '已确认死亡的角色不得在后续章节活着出场。'],
    choices: [
      { label: `《${customTitle || '残钱问道'}》`, hint: '药园杂役 + 三息残钱损寿元', reply: `我选《${customTitle || '残钱问道'}》，继续细化主角人设和药园困局。` },
      { label: '《借命三息》', hint: '更偏冷峻生死博弈感', reply: '我选《借命三息》这个书名，把寿元代价和紧迫感拉满。' },
      { label: '《青石暗账》', hint: '宗门暗账与灵脉阴谋线', reply: '我选《青石暗账》，加重宗门悬疑调查线。' },
    ],
  };
  const prompt = suspense ? {
    question: '先定哪个书名与切入方向？',
    options: [
      { label: `《${customTitle || '雾城第七当铺'}》`, hint: '当铺铁律 + 映忆破案', value: `我选《${customTitle || '雾城第七当铺'}》，细化主角与掌柜的关系和第一案。` },
      { label: '《典忆录》', hint: '偏冷峻单元剧悬疑风', value: '我选《典忆录》，把金手指的遗忘代价写得更狠一点。' },
      { label: '《雨夜契约行》', hint: '帮派势力博弈更重', value: '我选《雨夜契约行》，突出雾城军阀与帮派暗战。' },
    ],
  } : {
    question: '先定哪个书名与切入方向？',
    options: [
      { label: `《${customTitle || '残钱问道'}》`, hint: '药园杂役 + 三息残钱损寿元', value: `我选《${customTitle || '残钱问道'}》，继续细化主角人设和药园困局。` },
      { label: '《借命三息》', hint: '更偏冷峻生死博弈感', value: '我选《借命三息》这个书名，把寿元代价和紧迫感拉满。' },
      { label: '《青石暗账》', hint: '宗门暗账与灵脉阴谋线', value: '我选《青石暗账》，加重宗门悬疑调查线。' },
    ],
  };
  const reply = [
    `顺着你的想法，我先帮你碰撞了这套立项方向，书名候选：**《${pitch.title}》**（备选：《借命三息》《青石暗账》）：`,
    `- **主角**：${pitch.protagonist}`,
    `- **金手指与代价**：${pitch.goldenFinger}`,
    `- **第一卷抓手**：${pitch.coreConflict}`,
    '',
    '右侧已经帮你实时整理成结构化立项卡了。你可以直接点下方选项继续细化，或在输入框自由补充。',
  ].join('\n');
  return { reply, prompt, pitch, bibleMd: pitchToBibleMd(pitch), modelId: 'scripted' };
}

export function parseOutlineJson(raw, fallbackCount = 3) {
  const cleaned = String(raw ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  const start = cleaned.indexOf('{');
  if (start !== -1) {
    for (let end = cleaned.lastIndexOf('}'); end > start; end = cleaned.lastIndexOf('}', end - 1)) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && typeof parsed.outlineMd === 'string') {
          const chapters = Array.isArray(parsed.chapters)
            ? parsed.chapters
              .map((item, idx) => ({
                ordinal: Number.isInteger(Number(item?.ordinal)) && Number(item.ordinal) > 0 ? Number(item.ordinal) : idx + 1,
                title: String(item?.title || `第${idx + 1}章`).trim(),
                goal: String(item?.goal || '').trim(),
              }))
              .slice(0, Math.max(fallbackCount, 12))
            : [];
          return { outlineMd: parsed.outlineMd.trim(), chapters };
        }
      } catch { /* keep trimming */ }
    }
  }
  throw new AppError(502, '大纲策划模型未返回合法 JSON，请重试。');
}

function scriptedBible(work, premise) {
  const seed = premise.trim() || '少年意外觉醒古老传承，在危机四伏的世界中步步破局。';
  return [
    '## 一、世界与环境',
    `- 题材与背景：围绕「${work.title}」展开——${seed}`,
    '- 核心格局：外城资源匮乏、宗门/势力森严，信息与资源高度集中于上层。',
    '',
    '## 二、核心人设',
    '- 主角：林砚｜初始身份：外门杂役/底层学徒｜初始位置：青石镇｜性格：克制、重利弊、观察力敏锐。',
    '- 关键配角：沈墨｜初始身份：掌柜/引路人｜掌握关键线索但立场暧昧。',
    '',
    '## 三、金手指与核心卖点',
    '- 核心优势：可回溯/推演一次关键抉择的短时后果。',
    '- 能力边界与代价：每日仅能触发一次，过度使用会引发神识反噬，无法凭空获得境界或物资。',
    '',
    '## 四、不可违背的硬约束',
    '- 主角在前三章内不得无代价越级碾压高阶对手。',
    '- 任何已确认死亡的角色不得在后续章节中活着出场。',
    '- 金手指每次使用必须体现冷却或反噬代价。',
  ].join('\n');
}

function scriptedOutline(work, direction, chapterCount) {
  const dir = direction.trim() || '第一部分聚焦主角立足困境、首次触发金手指并卷入主线风波。';
  const count = Math.max(1, Math.min(chapterCount, 10));
  const templates = [
    { title: '微末起风', goal: '交代主角当前处境与环境压迫，引出危机事件，并在绝境边缘首次触发金手指，留下悬念。' },
    { title: '借势破局', goal: '主角利用金手指给出的有限线索反制对手，付出相应代价脱身，同时引起关键配角注意。' },
    { title: '暗潮入局', goal: '主角站稳脚跟并获得第一份关键资源，却发现背后牵扯更大势力博弈，正式踏入第一卷主线。' },
  ];
  const chapters = Array.from({ length: count }, (_, i) => ({
    ordinal: i + 1,
    title: templates[i]?.title ?? `风起第${i + 1}折`,
    goal: templates[i]?.goal ?? `承接第 ${i} 章发展，围绕「${dir}」推进主线冲突并留下结尾钩子。`,
  }));
  const outlineMd = [
    `# 《${work.title}》第一部分情节大纲`,
    '',
    `- 方向定位：${dir}`,
    '- 核心推进：困境开局 → 金手指初验与代价显现 → 借势破局并接入主线大局。',
    '- 关键伏笔：主角获得的线索指向更高层势力，后续章节逐步揭晓。',
  ].join('\n');
  return { outlineMd, chapters };
}

function textFromMessage(message) {
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  return (message.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('');
}

function scriptedDraft(context) {
  const prevTail = context.previousChapter?.body
    ? context.previousChapter.body.trim().slice(-60)
    : '夜色微沉，万籁俱寂。';
  return [
    `承接前文（${prevTail.replace(/\s+/g, ' ').slice(0, 30)}……），第 ${context.chapter.ordinal} 章《${context.chapter.title}》的故事就此展开。`,
    '',
    `按照既定目标「${context.chapter.goal || '推进主线'}」，众人依照既有设定谨慎前行，未违背前文已确认的事实与约束。`,
    '',
    `风声渐起，新的伏笔在暗处悄然落子。`,
  ].join('\n');
}

function scriptedReview(context, draft) {
  const blocking = [];
  if (draft.trim().length < 20) {
    blocking.push({ rule: '正文过短', quote: draft.trim(), evidence: '基础校验', detail: '草稿字数过少，不足以构成有效章节。' });
  }
  return {
    ok: blocking.length === 0,
    summary: `第 ${context.chapter.ordinal} 章《${context.chapter.title}》：承接前文并推进「${context.chapter.goal || '主线剧情'}」。`,
    blocking,
    advisory: context.dirtyWarning
      ? [{ topic: '前文已回改', quote: '', detail: context.dirtyWarning }]
      : [],
  };
}

export function createWritingPipeline({ store, novelLibrary = null, embed = embedTexts, localModels = [], callModel } = {}) {
  let sharedRuntime;

  async function resolveRuntime(selection, providerKey) {
    if (providerKey) {
      const runtime = await createModelRuntime(selection.provider, providerKey);
      registerOllama(runtime, localModels);
      return runtime;
    }
    sharedRuntime ??= createModelRuntime().then(runtime => {
      registerOllama(runtime, localModels);
      return runtime;
    }).catch(error => {
      sharedRuntime = undefined;
      throw error;
    });
    return sharedRuntime;
  }

  async function defaultCallModel({ stage, system, prompt, messages, modelSelection, providerKey, signal, onDelta }) {
    if (!modelSelection || modelSelection.mode === 'scripted') {
      return null; // Handled by scripted fallback in caller
    }
    const runtime = await resolveRuntime(modelSelection, providerKey);
    const model = runtime.getModel(modelSelection.provider, modelSelection.id);
    if (!model) throw new AppError(409, 'Pi SDK 未找到所选创作模型。');
    const context = {
      systemPrompt: system,
      messages: messages?.length
        ? messages.map(({ role, content }) => {
          const timestamp = Date.now();
          if (role === 'user') return { role, content, timestamp };
          return {
            role: 'assistant',
            content: [{ type: 'text', text: content }],
            api: model.api,
            provider: model.provider,
            model: model.id,
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'stop',
            timestamp,
          };
        })
        : [{ role: 'user', content: prompt, timestamp: Date.now() }],
    };
    const options = {
      signal,
      maxTokens: stage === 'draft' ? Math.min(model.maxTokens || 4096, 4096) : 2000,
      ...(modelSelection.provider === 'deepseek' && (stage === 'review' || stage === 'outline')
        ? { onPayload: payload => ({ ...payload, thinking: { type: 'disabled' } }) }
        : modelSelection.provider === 'anc-ollama'
          ? { onPayload: payload => ({ ...payload, reasoning_effort: 'none' }) }
          : {}),
    };
    if (onDelta) {
      let full = '';
      const stream = runtime.stream(model, context, options);
      for await (const event of stream) {
        if (event.type === 'text_delta' && event.delta) {
          full += event.delta;
          onDelta(event.delta);
        } else if (event.type === 'error') {
          throw new AppError(502, event.error?.errorMessage || '模型流式调用失败。');
        }
      }
      if (!full.trim()) {
        const final = await stream.result();
        full = textFromMessage(final);
      }
      return full;
    }
    const response = await runtime.complete(model, context, options);
    if (response.stopReason === 'error' || response.stopReason === 'aborted') {
      throw new AppError(response.stopReason === 'aborted' ? 504 : 502, response.errorMessage || '模型调用未完成。');
    }
    return textFromMessage(response);
  }

  const invoke = callModel ?? defaultCallModel;

  return {
    async brainstormPitch({ messages = [], modelSelection, providerKey, deadlineMs = 120_000, signal: externalSignal, onEvent }) {
      const emit = onEvent ?? (() => {});
      const clean = messages
        .filter(m => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
        .slice(-16)
        .map(m => ({ role: m.role, content: m.content.trim() }));
      if (!clean.length) throw new AppError(400, '请先说一句你的想法或想写的题材。');
      const timeoutSignal = AbortSignal.timeout(deadlineMs);
      const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
      if (!callModel && (!modelSelection || modelSelection.mode === 'scripted')) {
        const result = scriptedBrainstorm(clean);
        emit({ type: 'delta', text: result.reply });
        return result;
      }
      let rawAccum = '';
      let emittedLen = 0;
      let inStructured = false;
      const onDelta = onEvent ? delta => {
        rawAccum += delta;
        if (inStructured) return;
        const tagIdx = rawAccum.search(/<(?:choices|pitch)\b/i);
        if (tagIdx !== -1) {
          if (tagIdx > emittedLen) {
            emit({ type: 'delta', text: rawAccum.slice(emittedLen, tagIdx) });
            emittedLen = tagIdx;
          }
          inStructured = true;
          emit({ type: 'stage', stage: 'pitch', label: '正在整理选项与右侧立项卡…' });
          return;
        }
        // Hold back trailing potential '<choices' prefix (up to 9 chars) so raw tags never flash.
        const safeEnd = Math.max(emittedLen, rawAccum.length - 9);
        if (safeEnd > emittedLen) {
          emit({ type: 'delta', text: rawAccum.slice(emittedLen, safeEnd) });
          emittedLen = safeEnd;
        }
      } : undefined;
      const raw = await invoke({
        stage: 'brainstorm',
        system: BRAINSTORM_SYSTEM,
        messages: clean,
        prompt: clean.at(-1).content,
        modelSelection,
        providerKey,
        signal,
        onDelta,
      });
      const parsed = parseBrainstormResponse(raw);
      return {
        reply: parsed.reply,
        prompt: parsed.prompt,
        pitch: parsed.pitch,
        bibleMd: parsed.pitch ? pitchToBibleMd(parsed.pitch) : '',
        modelId: modelSelection?.key ?? 'scripted',
      };
    },

    async proposeBible({ workspace, workId, premise = '', modelSelection, providerKey, deadlineMs = 120_000, signal: externalSignal }) {
      const work = store.getWork(workspace, workId);
      const timeoutSignal = AbortSignal.timeout(deadlineMs);
      const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
      if (!callModel && (!modelSelection || modelSelection.mode === 'scripted')) {
        return { bibleMd: scriptedBible(work, premise), modelId: 'scripted' };
      }
      const prompt = [
        `作品名：《${work.title}》`,
        `作者构想（人设、环境、金手指、核心卖点）：\n${premise.trim() || '请基于书名构思一套结构完整、有明确金手指边界的长篇小说设定。'}`,
        work.bibleMd.trim() ? `已有设定参考（请在此基础上完善）：\n${work.bibleMd.trim()}` : '',
      ].filter(Boolean).join('\n\n');
      const bibleMd = String(await invoke({
        stage: 'bible',
        system: BIBLE_SYSTEM,
        prompt,
        modelSelection,
        providerKey,
        signal,
      }) ?? '').trim();
      if (!bibleMd) throw new AppError(502, '模型未生成有效设定草案。');
      return { bibleMd, modelId: modelSelection?.key ?? 'scripted' };
    },

    async proposeOutline({ workspace, workId, direction = '', chapterCount = 3, modelSelection, providerKey, deadlineMs = 120_000, signal: externalSignal }) {
      const work = store.getWork(workspace, workId);
      if (!work.bibleMd.trim()) throw new AppError(400, '请先在第 1 步确认并锁定作品设定卡，再规划情节大纲。');
      const count = Math.max(1, Math.min(Number(chapterCount) || 3, 10));
      const timeoutSignal = AbortSignal.timeout(deadlineMs);
      const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;
      if (!callModel && (!modelSelection || modelSelection.mode === 'scripted')) {
        return { ...scriptedOutline(work, direction, count), modelId: 'scripted' };
      }
      const prompt = [
        `作品名：《${work.title}》`,
        `## 已确认设定卡\n${work.bibleMd.trim()}`,
        `## 作者对第一部分的剧情方向\n${direction.trim() || '设计紧凑抓人的开篇，先立住主角困境与金手指边界，再引出第一卷核心冲突。'}`,
        `请规划第一部分整体大纲，并拆解前 ${count} 章的章节标题与每章目标。`,
      ].join('\n\n');
      const raw = await invoke({
        stage: 'outline',
        system: OUTLINE_SYSTEM,
        prompt,
        modelSelection,
        providerKey,
        signal,
      });
      return { ...parseOutlineJson(raw, count), modelId: modelSelection?.key ?? 'scripted' };
    },

    async generateChapter({
      workspace,
      workId,
      chapterId,
      modelSelection,
      providerKey,
      instruction = '',
      referenceBookIds = [],
      referenceQuery = '',
      deadlineMs = 180_000,
      signal: externalSignal,
      onEvent,
    }) {
      const emit = onEvent ?? (() => {});
      const timeoutSignal = AbortSignal.timeout(deadlineMs);
      const signal = externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal;

      // Stage 1: Deterministic, time-isolated context assembly (chapter < N only).
      emit({ type: 'stage', stage: 'context', label: '装配前文上下文（时点隔离）' });
      const context = await buildChapterContext(store, workspace, workId, chapterId);

      // Optional read-only style/scene/dialogue references from novel library.
      // Never enters canon and never injected into independent canon review.
      const references = [];
      let referenceBlock = '';
      const cleanRefIds = Array.isArray(referenceBookIds) ? [...new Set(referenceBookIds.filter(Boolean))].slice(0, 3) : [];
      if (novelLibrary && cleanRefIds.length) {
        const query = (referenceQuery.trim() || `${context.chapter.title} ${context.chapter.goal} ${instruction}`).trim();
        if (query) {
          emit({ type: 'stage', stage: 'references', label: '从参考书库检索场景与语言借鉴片段' });
          const vectors = await embed([query], { query: true });
          const hits = novelLibrary.searchByVectors(workspace, vectors, cleanRefIds)
            .sort((a, b) => b.score - a.score)
            .slice(0, 3);
          for (const hit of hits) {
            references.push({
              id: hit.id,
              documentId: hit.documentId,
              book: hit.book,
              title: hit.title,
              snippet: hit.text.slice(0, 260),
            });
          }
          if (references.length) {
            const items = references
              .map(ref => `- ${ref.title}：\n  ${ref.snippet}`)
              .join('\n');
            referenceBlock = `## 参考作品写法与场景摘录（仅限借鉴节奏、场景描写与人物语言风格，严禁照搬其中人名、地名、功法或设定）\n${items}`;
          }
        }
      }
      const manifest = { ...context.manifest, references };
      emit({ type: 'context', manifest, dirtyWarning: context.dirtyWarning });

      const draftSections = [context.prompt];
      if (referenceBlock) draftSections.push(referenceBlock);
      if (instruction.trim()) draftSections.push(`## 作者本轮补充指令\n${instruction.trim()}`);
      const draftPrompt = draftSections.join('\n\n');

      // Stage 2: Draft generation.
      emit({ type: 'stage', stage: 'draft', label: '起草本章正文' });
      let draftText;
      if (!callModel && (!modelSelection || modelSelection.mode === 'scripted')) {
        draftText = scriptedDraft(context);
        emit({ type: 'delta', text: draftText });
      } else {
        draftText = await invoke({
          stage: 'draft',
          system: DRAFT_SYSTEM,
          prompt: draftPrompt,
          modelSelection,
          providerKey,
          signal,
          onDelta: delta => emit({ type: 'delta', text: delta }),
        });
      }
      draftText = String(draftText ?? '').trim();
      if (!draftText) throw new AppError(502, '模型未生成有效章节草稿。');

      // Stage 3: Independent-context continuity review (no drafting history).
      emit({ type: 'stage', stage: 'review', label: '独立上下文连续性校对' });
      const reviewPrompt = [
        context.prompt,
        `## 待审查的本章草稿（第 ${context.chapter.ordinal} 章《${context.chapter.title}》）\n${draftText}`,
      ].join('\n\n');

      let review;
      if (!callModel && (!modelSelection || modelSelection.mode === 'scripted')) {
        review = scriptedReview(context, draftText);
      } else {
        const rawReview = await invoke({
          stage: 'review',
          system: REVIEW_SYSTEM,
          prompt: reviewPrompt,
          modelSelection,
          providerKey,
          signal,
        });
        review = parseReviewJson(rawReview);
      }
      if (draftText.length < 20 && !review.blocking.some(item => item.rule === '正文过短')) {
        review.blocking.unshift({ rule: '正文过短', quote: draftText, evidence: '确定性校验', detail: '草稿字数过少。' });
        review.ok = false;
      }
      emit({ type: 'review', review });

      // Stage 4: Persist immutable draft (never modifies canon until author commits).
      const version = await store.createDraftVersion(workspace, workId, chapterId, {
        body: draftText,
        baseCanonRevision: manifest.baseCanonRevision,
        review,
        contextManifest: manifest,
        modelId: modelSelection?.key ?? 'scripted',
      });

      const result = { version, draft: draftText, review, manifest };
      return result;
    },
  };
}
