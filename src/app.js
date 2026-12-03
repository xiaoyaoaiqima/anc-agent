import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { runAgent, modelInfo } from './agent.js';
import { actors, creators } from './seed.js';
import { AppError, createStore } from './store.js';
import { createRag } from './rag.js';

function requireText(value, label, limit) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new AppError(400, `${label}需填写，最多 ${limit} 字。`);
  return value.trim();
}

function patch(body) {
  const changes = {};
  if (body.instructions !== undefined) changes.instructions = requireText(body.instructions, 'Skill 指令', 1600);
  if (body.ranking !== undefined) {
    if (!['hands-on', 'engagement'].includes(body.ranking)) throw new AppError(400, '排序方式无效。');
    changes.ranking = body.ranking;
  }
  if (!Object.keys(changes).length) throw new AppError(400, '请填写变更。');
  return changes;
}

export function createApp({ store, agent = runAgent, rag } = {}) {
  if (!store) {
    const path = process.env.ANC_DB || (process.env.VERCEL ? join(tmpdir(), 'anc-demo.sqlite') : '.data/anc.sqlite');
    mkdirSync(dirname(path), { recursive: true });
    store = createStore(path);
    rag ??= createRag(path === ':memory:' ? path : `${path}.knowledge`);
  }
  rag ??= createRag();
  const app = express();
  app.disable('x-powered-by');
  const json = express.json({ limit: '20kb' });
  const pdfJson = express.json({ limit: '2900kb' });
  app.use((req, res, next) => (req.path === '/api/knowledge/documents' && req.method === 'POST' ? pdfJson : json)(req, res, next));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  const api = express.Router();
  const running = new Set();

  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.get('origin');
      if (origin && new URL(origin).host !== req.get('host')) throw new AppError(403, '仅允许同源操作。');
      if (!req.is('application/json')) throw new AppError(415, '请使用 JSON 请求。');
    }
    res.set('Cache-Control', 'no-store');
    const cookie = req.headers.cookie?.match(/(?:^|;\s*)anc_ws=([^;]+)/)?.[1];
    req.workspace = store.ensureWorkspace(cookie);
    req.actor = store.actor(req.workspace);
    if (cookie !== req.workspace) res.cookie('anc_ws', req.workspace, { httpOnly: true, sameSite: 'strict',
      secure: Boolean(process.env.VERCEL) || req.secure, maxAge: 86400000 });
    next();
  });
  const snapshot = req => ({
    actor: req.actor, actors: Object.values(actors), mode: modelInfo.mode, model: modelInfo,
    skills: store.listSkills(req.workspace, req.actor.id),
    proposals: store.proposals(req.workspace, req.actor.id),
    turns: store.turns(req.workspace, req.actor.id),
  });
  api.get('/state', (req, res) => res.json(snapshot(req)));
  api.get('/knowledge/documents', async (req, res) => res.json(await rag.documents(req.workspace)));
  api.post('/knowledge/documents', async (req, res) => {
    if (req.actor.role !== 'admin') throw new AppError(403, '由管理员导入和更新品牌资料。');
    const { product } = req.body;
    if (!['daily', 'family'].includes(product)) throw new AppError(400, '请选择所属产品。');
    const key = requireText(req.body.key, '资料 ID', 48);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(key)) throw new AppError(400, '资料 ID 使用小写字母、数字和连字符。');
    const title = requireText(req.body.title, '资料标题', 120);
    const encoded = requireText(req.body.pdf, 'PDF 文件', 2_800_000);
    if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(encoded)) throw new AppError(400, 'PDF 文件编码无效。');
    const result = await rag.ingestPdf(req.workspace, { product, key, title, pdf: Buffer.from(encoded, 'base64') });
    res.status(result.unchanged ? 200 : 201).json(result);
  });
  api.post('/identity', (req, res) => {
    store.switchActor(req.workspace, req.body.id);
    req.actor = store.actor(req.workspace);
    res.json(snapshot(req));
  });
  api.post('/chat', async (req, res) => {
    const message = requireText(req.body.message, '消息', 1000);
    const history = store.turns(req.workspace, req.actor.id);
    const previous = history.at(-1)?.skill.id;
    const inferred = /舆情|口碑|评价摘要/.test(message) ? 'sentiment'
      : /达人|KOC|实拍|投放/i.test(message) && previous === 'sentiment' ? 'creator-match' : previous || 'creator-match';
    const chosen = req.body.skillId || inferred;
    const skill = store.getSkill(req.workspace, req.actor.id, chosen);
    const product = req.body.product === 'family' ? 'family' : 'daily';
    const key = `${req.workspace}:${req.actor.id}`;
    if (running.has(key) || running.size >= 10) throw new AppError(429, '已有任务正在处理，请稍后再试。');
    if (modelInfo.mode === 'live') store.reserveLiveRun(req.workspace);
    running.add(key);
    try {
      await rag.ready();
      const context = history.filter(turn => (turn.product || 'daily') === product);
      const output = await agent({ skill, message, history: context, product, searchBrand: query => rag.search(query, product, req.workspace) });
      const turn = { ...output, id: randomUUID(), message, product, time: Date.now(), skill: { id: skill.id, name: skill.name, version: skill.version } };
      store.addTurn(req.workspace, req.actor.id, turn);
      res.json(turn);
    } finally {
      running.delete(key);
    }
  });
  api.post('/skills/:id/fork', (req, res) => res.status(201).json(store.privateCopy(req.workspace, req.actor.id, req.params.id)));
  api.patch('/skills/:id', (req, res) => res.json(store.editPrivate(req.workspace, req.actor.id, req.params.id, req.body.baseVersion, patch(req.body))));
  api.post('/skills/:id/save-draft', (req, res) => res.json(store.saveDraft(req.workspace, req.actor.id, req.params.id,
    req.body.baseVersion, patch(req.body), requireText(req.body.sourceTurnId, '对话 ID', 60))));
  api.post('/skills/:id/proposals', (req, res) => {
    const skill = store.getSkill(req.workspace, req.actor.id, req.params.id);
    if (skill.version !== req.body.baseVersion) throw new AppError(409, '草案依据的版本已变化。');
    const turnId = req.body.sourceTurnId;
    if (turnId && !store.turns(req.workspace, req.actor.id).some(turn => turn.id === turnId && turn.skill.id === skill.id)) {
      throw new AppError(400, '草稿来源与当前 Skill 不匹配。');
    }
    res.status(201).json(store.propose(req.workspace, req.actor.id, skill, patch(req.body), turnId));
  });
  api.post('/proposals/:id/publish', (req, res) => res.json(store.publish(req.workspace, req.actor.id, req.params.id)));
  api.post('/mock/production/jobs', (req, res) => {
    const token = requireText(req.get('idempotency-key'), '幂等键', 120);
    const creatorIds = req.body.creatorIds;
    if (!Array.isArray(creatorIds) || !creatorIds.length || creatorIds.length > 3 ||
        new Set(creatorIds).size !== creatorIds.length ||
        creatorIds.some(id => !creators.some(creator => creator.id === id))) throw new AppError(400, '请选择有效的达人账号。');
    const config = { sellingPoint: requireText(req.body.sellingPoint, '卖点', 200), persona: requireText(req.body.persona, '人设', 200),
      format: requireText(req.body.format, '体裁', 200), creatorIds };
    res.json(store.job(req.workspace, req.actor.id, token, config));
  });
  api.get('/mock/production/jobs/:id', (req, res) => res.json(store.getJob(req.workspace, req.actor.id, req.params.id)));
  app.use('/api', api);
  app.use(express.static('public'));
  app.use((_req, res) => res.status(404).json({ error: '未找到接口。' }));
  app.use((error, _req, res, _next) => {
    if (!error.status || error.status >= 500) console.error(error.name, error.message);
    res.status(error.status || 500).json({ error: error.status ? error.message : '处理失败，请稍后再试。' });
  });
  return app;
}
