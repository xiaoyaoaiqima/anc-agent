import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { runAgent } from './agent.js';
import { createModelCatalog, requireModel, validateModelCredential } from './models.js';
import { BUILTIN_NOVEL_ID } from './novel.js';
import { createLimiter, mountAuth, trustProxy } from './security.js';
import { hostInfo, ollamaStatusSnapshot } from './host.js';
import { openSse, sseHeartbeat, sseSend } from './sse.js';
import { actors, creators } from './seed.js';
import { AppError, createStore } from './store.js';
import { contentDisposition } from './blob-store.js';
import { createRag } from './rag.js';
import { createWritingStore } from './writing/store.js';
import { createWritingPipeline } from './writing/pipeline.js';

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

export function createApp({ store, agent = runAgent, rag, blobs, novel, novelLibrary, writingStore, writingPipeline, localModels, auth, validateCredential = validateModelCredential, models = createModelCatalog({ localModels, novelModel: novel?.modelId }) } = {}) {
  if (!store) {
    const path = process.env.ANC_DB || (process.env.VERCEL ? join(tmpdir(), 'anc-demo.sqlite') : '.data/anc.sqlite');
    mkdirSync(dirname(path), { recursive: true });
    store = createStore(path);
    rag ??= createRag(path === ':memory:' ? path : `${path}.knowledge`, blobs ? { blobs } : undefined);
    writingStore ??= createWritingStore({ path: path === ':memory:' ? ':memory:' : `${path}.writing`, ...(blobs ? { blobs } : {}) });
  }
  rag ??= createRag(':memory:', blobs ? { blobs } : undefined);
  writingStore ??= createWritingStore({ path: ':memory:', ...(blobs ? { blobs } : {}) });
  writingPipeline ??= createWritingPipeline({ store: writingStore, novelLibrary, localModels });
  store.syncCatalog(models.projects);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy(process.env.ANC_TRUST_PROXY, Boolean(auth?.publicOrigin)));
  const json = express.json({ limit: '20kb' });
  const pdfJson = express.json({ limit: '2900kb' });
  const writingJson = express.json({ limit: '2mb' });
  // A whole novel rides in one request, so its route gets a dedicated ceiling.
  const novelJson = express.json({ limit: '26mb' });
  app.use((req, res, next) => {
    if (req.method === 'POST' && req.path.startsWith('/api/knowledge/novel/works')) return novelJson(req, res, next);
    if ((req.method === 'POST' || req.method === 'PATCH') && req.path.startsWith('/api/writing/')) return writingJson(req, res, next);
    return (req.path === '/api/knowledge/documents' && req.method === 'POST' ? pdfJson : json)(req, res, next);
  });
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    next();
  });
  const api = express.Router();
  const running = new Set();
  // The local model serves every account, so its novel runs stay serialized across workspaces.
  let localNovelRuns = 0;
  // Validating a key sends a real request to the provider, so accounts cannot do it without bound.
  const checks = createLimiter(15 * 60 * 1000);
  const limitChecks = workspace => {
    if (checks.take(workspace) >= 10) throw new AppError(429, 'API Key 校验过于频繁，请稍后再试。');
  };

  api.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.get('origin');
      if (origin && new URL(origin).host !== req.get('host')) throw new AppError(403, '仅允许同源操作。');
      if (!req.is('application/json')) throw new AppError(415, '请使用 JSON 请求。');
    }
    res.set('Cache-Control', 'no-store');
    next();
  });
  if (auth) mountAuth(api, store, auth);
  else api.get('/auth/status', (_req, res) => res.json({ enabled: false }));
  api.use((req, res, next) => {
    if (auth) req.workspace = req.user.workspace;
    else {
      const cookie = req.headers.cookie?.match(/(?:^|;\s*)anc_ws=([^;]+)/)?.[1];
      req.workspace = store.ensureWorkspace(cookie);
      if (cookie !== req.workspace) res.cookie('anc_ws', req.workspace, { httpOnly: true, sameSite: 'strict',
        secure: Boolean(process.env.VERCEL) || req.secure, maxAge: 86400000 });
    }
    req.actor = req.user ? store.accountActor(req.user) : store.actor(req.workspace);
    next();
  });
  const turnsFor = req => store.turns(req.workspace, req.actor.id);
  const belongsTo = (turn, project) => project === 'novel' ? turn.product === 'novel' : turn.product !== 'novel';
  const providers = ['deepseek', 'openai'];
  const userProviders = req => auth ? new Map(store.credentialStatus(req.workspace).map(row => [row.provider, row])) : new Map();
  const getProject = (req, id) => {
    if (!Object.hasOwn(models.projects, id)) throw new AppError(404, '找不到项目。');
    const configured = userProviders(req);
    return { defaultModel: models.projects[id].defaultModel, models: store.catalogModels(id).map(model => ({
      ...model, available: model.available || configured.has(model.provider),
    })) };
  };
  const providerKey = (req, selection) => {
    if (!auth || !selection.cloud) return undefined;
    const secret = store.credential(req.workspace, selection.provider);
    if (!secret) return undefined;
    try { return auth.vault.open(req.workspace, selection.provider, secret); }
    catch { throw new AppError(503, '无法读取 API Key，请检查服务端加密配置。'); }
  };
  const projectModel = (req, id) => store.projectModel(req.workspace, id) ?? getProject(req, id).defaultModel.key;
  const sessionsFor = (req, id) => store.sessions(req.workspace, req.actor.id, id);
  const getSession = (req, id, sessionId = 'main') => {
    getProject(req, id);
    const session = sessionsFor(req, id).find(row => row.id === sessionId);
    if (!session) throw new AppError(404, '此项目中找不到该会话。');
    return session;
  };
  const modelFor = (req, id, session) => requireModel(getProject(req, id), session.model ?? projectModel(req, id));
  const historyFor = (req, id, session) => turnsFor(req)
    .filter(turn => belongsTo(turn, id) && (turn.sessionId ?? 'main') === session.id);
  const publications = (req, project) => req.user ? store.publishedSkills(req.user.id, project) : [];
  const activeShares = (req, project) => publications(req, project).filter(skill => !skill.disabled && skill.mode !== 'off');
  const publicSkillList = req => publications(req).map(({ id, name, description, instructions, project, version, disabled, mode }) =>
    ({ id, name, description, instructions, project, version, disabled, mode }));

  const snapshot = req => {
    const turns = turnsFor(req);
    // Local-model deployments report their host so the UI can show load state;
    // the probe is cached and refreshed in the background to keep /state sync.
    const ollamaModels = [...new Set(Object.values(models.projects).flatMap(project => (project.models ?? []))
      .filter(model => model.provider === 'anc-ollama').map(model => model.id))];
    const novelSessions = novelLibrary ? new Map(sessionsFor(req, 'novel').map(session => [session.id, store.sessionDocuments(req.workspace, req.actor.id, session.id)])) : null;
    const projects = Object.fromEntries(Object.keys(models.projects).map(id => {
      const config = getProject(req, id);
      return [id, { defaultModel: projectModel(req, id), serverDefault: config.defaultModel.key,
        models: config.models, sessions: sessionsFor(req, id).map(session =>
          novelSessions?.has(session.id) ? { ...session, documents: novelSessions.get(session.id) } : session) }];
    }));
    const brandKey = projects.brand.sessions[0].model ?? projects.brand.defaultModel;
    const model = projects.brand.models.find(option => option.key === brandKey) ?? models.projects.brand.defaultModel;
    return {
      actor: req.actor, actors: req.user ? [req.actor] : Object.values(actors), mode: model.mode, model, projects,
      host: { machine: hostInfo(), ollama: ollamaStatusSnapshot(ollamaModels), ollamaModels },
      account: req.user ? { username: req.user.username, isAdmin: req.user.role === 'admin' } : null,
      providerCredentials: auth ? providers.map(provider => {
        const details = userProviders(req).get(provider);
        const serverConfigured = Object.values(models.projects).some(project => project.models.some(model => model.provider === provider && model.available));
        return { provider, updatedAt: details?.updatedAt ?? null, validatedAt: details?.validatedAt ?? null,
          validatedModel: details?.validatedModel ?? null, serverConfigured };
      }) : [],
      skills: store.listSkills(req.workspace, req.actor.id, Boolean(req.user)),
      publishedSkills: publicSkillList(req),
      publicationRequests: req.user ? store.publicationRequests(req.workspace, req.actor.id) : [],
      proposals: store.proposals(req.workspace, req.actor),
      turns: turns.filter(turn => belongsTo(turn, 'brand')),
      novel: novel ? { modelId: novel.modelId, chapters: novel.chapters, passageCount: novel.passageCount,
        books: [{ id: BUILTIN_NOVEL_ID, title: '凡人修仙传', chapters: novel.chapters },
          ...novelLibrary ? novelLibrary.catalog(req.workspace) : []],
        skillOptions: (novel.skillOptions ?? []).filter(skill => !store.disabledNovelSkills().includes(skill.id)),
        turns: turns.filter(turn => belongsTo(turn, 'novel')) } : null,
    };
  };
  api.get('/state', (req, res) => res.json(snapshot(req)));
  if (auth) {
    const admin = express.Router();
    admin.use((req, _res, next) => {
      if (req.user.role !== 'admin') throw new AppError(403, '需要系统管理员权限。');
      next();
    });
    admin.get('/', (_req, res) => res.json({ users: store.adminUsers(), publicationRequests: store.pendingPublications() }));
    admin.get('/skills', async (req, res) => {
      const disabled = store.disabledNovelSkills();
      const novelSkills = await Promise.all((novel?.skillOptions ?? []).map(async skill => {
        const source = await novel.shareableSkill(skill.id);
        return { ...skill, project: 'novel', workspace: '', disabled: disabled.includes(skill.id),
          version: source.version, instructions: source.body.instructions };
      }));
      const shared = publications(req);
      const skills = [...store.adminSkills(), ...novelSkills].map(skill => {
        const published = shared.find(item => item.project === skill.project && item.workspace === skill.workspace && item.sourceId === skill.id);
        return { ...skill, publicationId: published?.id, publishedVersion: published?.version };
      });
      res.json(skills);
    });
    admin.patch('/users/:id', (req, res) => {
      if (typeof req.body.disabled !== 'boolean') throw new AppError(400, '请选择启用或停用。');
      store.setUserDisabled(req.params.id, req.body.disabled);
      res.json({ ok: true });
    });
    admin.patch('/skills', (req, res) => {
      const { project, workspace, id, disabled } = req.body;
      if (typeof disabled !== 'boolean' || typeof workspace !== 'string' || typeof id !== 'string') {
        throw new AppError(400, '请选择 Skill 和启用状态。');
      }
      if (project !== 'brand' && !(project === 'novel' && workspace === '' && novel?.skillOptions?.some(skill => skill.id === id))) {
        throw new AppError(404, '找不到 Skill。');
      }
      store.setSkillDisabled(project, workspace, id, disabled);
      res.json({ ok: true });
    });
    admin.post('/skills/publications', async (req, res) => {
      const { project, workspace, id } = req.body;
      if (typeof workspace !== 'string' || typeof id !== 'string') throw new AppError(400, '请选择 Skill。');
      let source;
      if (project === 'brand') source = store.brandSkillSource(workspace, id);
      else if (project === 'novel' && workspace === '' && novel?.shareableSkill) source = await novel.shareableSkill(id);
      else throw new AppError(404, '找不到 Skill。');
      store.publishSkill(project, workspace, source);
      res.status(201).json({ ok: true });
    });
    admin.delete('/skills/publications/:id', (req, res) => {
      store.unpublishSkill(req.params.id);
      res.json({ ok: true });
    });
    admin.post('/publication-requests/:id/decide', (req, res) => {
      const { approve, reason } = req.body;
      if (typeof approve !== 'boolean' || (reason !== undefined && (typeof reason !== 'string' || reason.length > 200))) {
        throw new AppError(400, '请选择同意或退回，退回原因最多 200 字。');
      }
      store.decidePublication(req.params.id, req.user.id, approve, reason?.trim() || null);
      res.json({ publicationRequests: store.pendingPublications() });
    });
    api.use('/admin', admin);
    api.patch('/skills/publications/:id/mode', (req, res) => {
      const { mode } = req.body;
      if (!['auto', 'manual', 'off'].includes(mode)) throw new AppError(400, '请选择有效的启用方式。');
      store.setPublishedSkillMode(req.user.id, req.params.id, mode);
      res.json(publicSkillList(req));
    });
    api.post('/skills/:id/publication-requests', (req, res) =>
      res.status(201).json(store.requestPublication(req.workspace, req.actor.id, req.params.id)));
  }
  const modelForCheck = provider => {
    if (!providers.includes(provider)) throw new AppError(404, '不支持这个模型提供商。');
    const candidates = store.catalogModels('brand').filter(model => model.provider === provider);
    const model = candidates.find(option => option.id === 'deepseek-flash') ?? candidates[0];
    if (!model) throw new AppError(503, '没有可用的校验模型。');
    return model.id;
  };
  const readKey = value => {
    if (typeof value !== 'string' || !/^[!-~]{8,512}$/.test(value.trim())) {
      throw new AppError(400, '请输入有效的 API Key，不要包含空格。');
    }
    return value.trim();
  };
  if (auth) {
    api.post('/models/credentials/:provider/validate', async (req, res) => {
      limitChecks(req.workspace);
      const { provider } = req.params;
      const model = modelForCheck(provider);
      const supplied = req.body?.apiKey;
      if (supplied !== undefined) {
        return res.json(await validateCredential(provider, model, readKey(supplied)));
      }
      const encrypted = store.credential(req.workspace, provider);
      if (!encrypted) throw new AppError(404, '还没有保存这个提供商的 API Key。');
      const key = providerKey(req, { provider, cloud: true });
      const verification = await validateCredential(provider, model, key);
      store.markCredentialVerified(req.workspace, provider, encrypted, verification);
      return res.json(verification);
    });
    api.put('/models/credentials/:provider', async (req, res) => {
      const { provider } = req.params;
      const model = modelForCheck(provider);
      const { apiKey } = req.body;
      if (apiKey === null) store.saveCredential(req.workspace, provider, null);
      else {
        limitChecks(req.workspace);
        const key = readKey(apiKey);
        const previous = store.credential(req.workspace, provider);
        const verification = await validateCredential(provider, model, key);
        const encrypted = auth.vault.seal(req.workspace, provider, key);
        store.saveCredential(req.workspace, provider, encrypted, previous, verification);
      }
      res.json(snapshot(req));
    });
  }
  api.patch('/projects/:project/model', (req, res) => {
    const project = getProject(req, req.params.project);
    const { model } = req.body;
    if (model !== null) requireModel(project, model);
    store.setProjectModel(req.workspace, req.params.project, model);
    res.json(snapshot(req));
  });
  api.post('/projects/:project/sessions', (req, res) => {
    getProject(req, req.params.project);
    const name = requireText(req.body.name, '会话名称', 70);
    const session = store.addSession(req.workspace, req.actor.id, req.params.project, name);
    res.status(201).json(session);
  });
  api.patch('/projects/:project/sessions/:session/model', (req, res) => {
    const project = getProject(req, req.params.project);
    const session = getSession(req, req.params.project, req.params.session);
    const { model } = req.body;
    if (model !== null) requireModel(project, model);
    store.setSessionModel(req.workspace, req.actor.id, req.params.project, session, model);
    res.json(snapshot(req));
  });
  api.patch('/projects/novel/sessions/:session/documents', (req, res) => {
    if (!novelLibrary) throw new AppError(404, '未启用作品库。');
    const session = getSession(req, 'novel', req.params.session);
    const { documents } = req.body;
    if (documents !== null && !Array.isArray(documents)) throw new AppError(400, '请选择要检索的作品或恢复自动。');
    const ids = documents === null ? [] : [...new Set(documents)];
    const catalog = new Set([...novelLibrary.catalog(req.workspace).map(book => book.id), BUILTIN_NOVEL_ID]);
    if (ids.some(id => !catalog.has(id))) throw new AppError(404, '找不到要检索的作品。');
    store.setSessionDocuments(req.workspace, req.actor.id, session.id, ids);
    res.json(snapshot(req));
  });
  api.get('/knowledge/documents', async (req, res) => res.json(await rag.documents(req.workspace)));
  api.get('/knowledge/documents/:product/:key/file', async (req, res) => {
    const { product, key } = req.params;
    if (!['daily', 'family'].includes(product)) throw new AppError(404, '找不到该资料。');
    const download = req.query.download === '1' || req.query.download === 'true';
    if (req.query.raw === '1') {
      const file = await rag.readDocumentFile(req.workspace, product, key);
      res.set('Content-Type', file.contentType);
      res.set('Content-Disposition', contentDisposition(download ? 'attachment' : 'inline', file.filename));
      return res.send(file.buffer);
    }
    const file = await rag.documentFile(req.workspace, product, key, { download });
    const url = file.mode === 's3'
      ? file.url
      : `/api/knowledge/documents/${product}/${encodeURIComponent(key)}/file?raw=1${download ? '&download=1' : ''}`;
    if (req.query.redirect === '1') return res.redirect(302, url);
    res.json({ mode: file.mode, url, expiresIn: file.expiresIn, filename: file.filename, title: file.title, format: file.format });
  });
  api.get('/knowledge/documents/:product/:key/pages/:page', async (req, res) => {
    const { product, key, page } = req.params;
    if (!['daily', 'family'].includes(product) || !/^[1-9]\d{0,8}$/.test(page)) throw new AppError(404, '找不到该资料页。');
    res.json(await rag.documentPage(req.workspace, product, key, Number(page)));
  });
  if (novel?.listChapters) {
    api.get('/knowledge/novel/chapters', (_req, res) => res.json(novel.listChapters()));
    api.get('/knowledge/novel/chapters/:number', (req, res) => {
      if (!/^[1-9]\d{0,8}$/.test(req.params.number)) throw new AppError(404, '未找到该章节。');
      res.json(novel.readChapter(Number(req.params.number)));
    });
  }
  if (novelLibrary) {
    api.get('/knowledge/novel/works', (req, res) => res.json(novelLibrary.works(req.workspace)));
    api.get('/knowledge/novel/works/:id', (req, res) => {
      const info = novelLibrary.work(req.workspace, req.params.id);
      if (info.status === 'ready') info.chapters = novelLibrary.chapters(req.workspace, req.params.id);
      res.json(info);
    });
    api.get('/knowledge/novel/works/:id/chapters/:ordinal', (req, res) => {
      if (!/^[1-9]\d{0,7}$/.test(req.params.ordinal)) throw new AppError(404, '未找到该章节。');
      res.json(novelLibrary.readChapter(req.workspace, req.params.id, Number(req.params.ordinal)));
    });
    api.post('/knowledge/novel/works', async (req, res) => {
      const title = requireText(req.body.title, '作品名', 120);
      const text = requireText(req.body.text, '正文', 8_000_000);
      res.status(202).json(await novelLibrary.import(req.workspace, { title, text }));
    });
    api.post('/knowledge/novel/works/:id/versions', async (req, res) => {
      const text = requireText(req.body.text, '正文', 8_000_000);
      res.status(202).json(await novelLibrary.importVersion(req.workspace, req.params.id, text));
    });
  }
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
  const optionalText = (value, label, limit) => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.length > limit) throw new AppError(400, `${label}最多 ${limit} 字。`);
    return value;
  };
  api.get('/writing/references', (req, res) => res.json(novelLibrary ? novelLibrary.catalog(req.workspace) : []));
  api.get('/writing/works', (req, res) => res.json(writingStore.listWorks(req.workspace)));
  api.post('/writing/brainstorm', async (req, res) => {
    const messages = Array.isArray(req.body.messages) ? req.body.messages : [];
    const project = getProject(req, 'brand');
    const modelSelection = requireModel(project, req.body.model ?? projectModel(req, 'brand'));
    const ownKey = modelSelection.cloud ? providerKey(req, modelSelection) : undefined;
    if (modelSelection.cloud && !ownKey) store.reserveLiveRun(req.workspace);
    const stream = Boolean(req.body.stream);
    const abort = new AbortController();
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    req.on('close', onClose);
    const onEvent = stream ? event => sseSend(res, event.type, event) : undefined;
    if (stream) openSse(res);
    const stopHeartbeat = stream ? sseHeartbeat(res) : null;
    try {
      const result = await writingPipeline.brainstormPitch({
        messages, modelSelection, providerKey: ownKey, signal: abort.signal, onEvent,
      });
      if (stream) { sseSend(res, 'done', result); res.end(); } else res.json(result);
    } catch (error) {
      if (stream) { sseSend(res, 'error', { message: error.status ? error.message : '灵感对话失败，请稍后再试。' }); res.end(); }
      else throw error;
    } finally {
      req.off('close', onClose);
      stopHeartbeat?.();
    }
  });
  api.post('/writing/works', (req, res) => {
    const title = requireText(req.body.title, '作品名', 120);
    const bibleMd = optionalText(req.body.bibleMd, '设定卡', 200_000) ?? '';
    const outlineMd = optionalText(req.body.outlineMd, '大纲与约束', 200_000) ?? '';
    res.status(201).json(writingStore.createWork(req.workspace, { title, bibleMd, outlineMd }));
  });
  api.get('/writing/works/:id', (req, res) => res.json(writingStore.getWork(req.workspace, req.params.id)));
  api.patch('/writing/works/:id', (req, res) => {
    const title = req.body.title !== undefined ? requireText(req.body.title, '作品名', 120) : undefined;
    const bibleMd = optionalText(req.body.bibleMd, '设定卡', 200_000);
    const outlineMd = optionalText(req.body.outlineMd, '大纲与约束', 200_000);
    if (title === undefined && bibleMd === undefined && outlineMd === undefined) throw new AppError(400, '请提供要更新的作品内容。');
    res.json(writingStore.updateWork(req.workspace, req.params.id, { title, bibleMd, outlineMd }));
  });
  api.post('/writing/works/:id/propose-bible', async (req, res) => {
    const premise = optionalText(req.body.premise, '作品构想', 8_000) ?? '';
    const project = getProject(req, 'brand');
    const modelSelection = requireModel(project, req.body.model ?? projectModel(req, 'brand'));
    const ownKey = modelSelection.cloud ? providerKey(req, modelSelection) : undefined;
    if (modelSelection.cloud && !ownKey) store.reserveLiveRun(req.workspace);
    res.json(await writingPipeline.proposeBible({
      workspace: req.workspace, workId: req.params.id, premise, modelSelection, providerKey: ownKey,
    }));
  });
  api.post('/writing/works/:id/propose-outline', async (req, res) => {
    const direction = optionalText(req.body.direction, '情节方向', 8_000) ?? '';
    const chapterCount = req.body.chapterCount !== undefined ? Number(req.body.chapterCount) : 3;
    const project = getProject(req, 'brand');
    const modelSelection = requireModel(project, req.body.model ?? projectModel(req, 'brand'));
    const ownKey = modelSelection.cloud ? providerKey(req, modelSelection) : undefined;
    if (modelSelection.cloud && !ownKey) store.reserveLiveRun(req.workspace);
    res.json(await writingPipeline.proposeOutline({
      workspace: req.workspace, workId: req.params.id, direction, chapterCount, modelSelection, providerKey: ownKey,
    }));
  });
  api.post('/writing/works/:id/apply-outline', (req, res) => {
    const outlineMd = requireText(req.body.outlineMd, '情节大纲', 200_000);
    const chapters = Array.isArray(req.body.chapters) ? req.body.chapters : [];
    res.json(writingStore.applyOutline(req.workspace, req.params.id, { outlineMd, chapters }));
  });
  api.post('/writing/works/:id/chapters', async (req, res) => {
    const title = requireText(req.body.title, '章节标题', 120);
    const goal = optionalText(req.body.goal, '本章目标', 4_000) ?? '';
    const body = optionalText(req.body.body, '章节正文', 200_000);
    const summary = optionalText(req.body.summary, '章节摘要', 2_000) ?? '';
    const ordinal = req.body.ordinal !== undefined ? Number(req.body.ordinal) : undefined;
    const commit = Boolean(req.body.commit);
    if (commit && (body === undefined || !body.trim())) throw new AppError(400, '直接提交正史章节需要提供正文。');
    res.status(201).json(await writingStore.createChapter(req.workspace, req.params.id, { ordinal, title, goal, body, summary, commit }));
  });
  api.get('/writing/works/:id/chapters/:chapterId', async (req, res) => {
    res.json(await writingStore.getChapter(req.workspace, req.params.id, req.params.chapterId));
  });
  api.get('/writing/works/:id/chapters/:chapterId/versions/:versionId', async (req, res) => {
    res.json(await writingStore.getVersionBody(req.workspace, req.params.id, req.params.chapterId, req.params.versionId));
  });
  api.post('/writing/works/:id/chapters/:chapterId/generate', async (req, res) => {
    const instruction = optionalText(req.body.instruction, '补充指令', 4_000) ?? '';
    const referenceQuery = optionalText(req.body.referenceQuery, '参考检索词', 400) ?? '';
    const referenceBookIds = Array.isArray(req.body.referenceBookIds)
      ? req.body.referenceBookIds.filter(id => typeof id === 'string' && id.trim()).slice(0, 3)
      : [];
    const requestedModel = req.body.model;
    const project = getProject(req, 'brand');
    const modelSelection = requireModel(project, requestedModel ?? projectModel(req, 'brand'));
    const lockKey = `${req.workspace}:${req.actor.id}:writing:${req.params.id}`;
    if (running.has(lockKey) || running.size >= 10) throw new AppError(429, '该作品正在生成章节草稿，请稍后再试。');
    const ownKey = modelSelection.cloud ? providerKey(req, modelSelection) : undefined;
    if (modelSelection.cloud && !ownKey) store.reserveLiveRun(req.workspace);
    running.add(lockKey);
    const abort = new AbortController();
    const onClose = () => { if (!res.writableEnded) abort.abort(); };
    req.on('close', onClose);
    const stream = Boolean(req.body.stream);
    const onEvent = stream ? event => sseSend(res, event.type, event) : undefined;
    if (stream) openSse(res);
    const stopHeartbeat = stream ? sseHeartbeat(res) : null;
    try {
      const result = await writingPipeline.generateChapter({
        workspace: req.workspace,
        workId: req.params.id,
        chapterId: req.params.chapterId,
        modelSelection,
        providerKey: ownKey,
        instruction,
        referenceBookIds,
        referenceQuery,
        signal: abort.signal,
        onEvent,
      });
      if (stream) { sseSend(res, 'done', result); res.end(); } else res.status(201).json(result);
    } catch (error) {
      if (stream) { sseSend(res, 'error', { message: error.status ? error.message : '章节生成失败，请稍后再试。' }); res.end(); }
      else throw error;
    } finally {
      req.off('close', onClose);
      stopHeartbeat?.();
      running.delete(lockKey);
    }
  });
  api.post('/writing/works/:id/chapters/:chapterId/versions/:versionId/commit', async (req, res) => {
    const editedBody = optionalText(req.body.editedBody, '修订正文', 200_000);
    const summary = optionalText(req.body.summary, '章节摘要', 2_000);
    const expectedActiveVersionId = req.body.expectedActiveVersionId;
    const canonChanged = req.body.canonChanged === undefined ? true : Boolean(req.body.canonChanged);
    res.json(await writingStore.commitVersion(req.workspace, req.params.id, req.params.chapterId, req.params.versionId, {
      expectedActiveVersionId, editedBody, summary, canonChanged,
    }));
  });
  api.post('/writing/works/:id/chapters/:chapterId/versions/:versionId/reject', (req, res) => {
    res.json(writingStore.rejectVersion(req.workspace, req.params.id, req.params.chapterId, req.params.versionId));
  });
  if (!auth) api.post('/identity', (req, res) => {
    store.switchActor(req.workspace, req.body.id);
    req.actor = store.actor(req.workspace);
    res.json(snapshot(req));
  });
  if (novel) api.post('/novel/chat', async (req, res) => {
    const message = requireText(req.body.message, '消息', 1000);
    const { workspace, actor } = req;
    const session = getSession(req, 'novel', req.body.sessionId);
    const modelSelection = modelFor(req, 'novel', session);
    const sharedSkills = activeShares(req, 'novel');
    const selectedSkill = sharedSkills.find(skill => skill.id === req.body.skillId);
    if (req.body.skillId && !selectedSkill) throw new AppError(404, '找不到已启用的 Skill。');
    const key = `${workspace}:${actor.id}:novel`;
    const local = !modelSelection.cloud;
    if (running.has(key) || running.size >= 10) throw new AppError(429, '小说对话正在处理上一条问题，请稍后再试。');
    if (local && localNovelRuns) throw new AppError(429, '本地模型正在处理另一位用户的问题，请稍后再试。');
    const ownKey = modelSelection.cloud ? providerKey(req, modelSelection) : undefined;
    if (modelSelection.cloud && !ownKey) store.reserveLiveRun(workspace);
    running.add(key);
    if (local) localNovelRuns++;
    const onEvent = req.body.stream ? event => sseSend(res, event.type, event) : undefined;
    if (req.body.stream) openSse(res);
    const stopHeartbeat = req.body.stream ? sseHeartbeat(res) : null;
    try {
      const history = historyFor(req, 'novel', session);
      const output = await novel.run({ message, history, modelSelection, providerKey: ownKey,
        sharedSkills, selectedSkill, disabledSkills: store.disabledNovelSkills(),
        workspace, pinnedDocuments: store.sessionDocuments(workspace, actor.id, session.id), onEvent });
      const turn = { ...output, id: randomUUID(), message, product: 'novel', sessionId: session.id, model: modelSelection, time: Date.now() };
      store.addTurn(workspace, actor.id, turn);
      if (req.body.stream) { sseSend(res, 'done', turn); res.end(); } else res.json(turn);
    } catch (error) {
      if (req.body.stream) { sseSend(res, 'error', { message: error.status ? error.message : '处理失败，请稍后再试。' }); res.end(); }
      else throw error;
    } finally {
      stopHeartbeat?.();
      running.delete(key);
      if (local) localNovelRuns--;
    }
  });
  api.post('/chat', async (req, res) => {
    const message = requireText(req.body.message, '消息', 1000);
    const session = getSession(req, 'brand', req.body.sessionId);
    const modelSelection = modelFor(req, 'brand', session);
    const history = historyFor(req, 'brand', session);
    const shares = activeShares(req, 'brand');
    const previousTurn = history.at(-1)?.skill;
    const previous = previousTurn?.shared ? previousTurn.workflow : previousTurn?.id;
    const inferred = /舆情|口碑|评价摘要/.test(message) ? 'sentiment'
      : /达人|KOC|实拍|投放/i.test(message) && previous === 'sentiment' ? 'creator-match' : previous || 'creator-match';
    const workflowFor = skill => skill.tools.includes('summarize_sentiment') ? 'sentiment' : 'creator-match';
    const shared = req.body.skillId
      ? shares.find(skill => skill.id === req.body.skillId)
      : shares.find(skill => skill.mode === 'auto' && workflowFor(skill) === inferred);
    const skill = shared ?? store.getSkill(req.workspace, req.actor.id, req.body.skillId || inferred);
    const product = req.body.product === 'family' ? 'family' : 'daily';
    const key = `${req.workspace}:${req.actor.id}`;
    if (running.has(key) || running.size >= 10) throw new AppError(429, '已有任务正在处理，请稍后再试。');
    // The demo quota guards the server's own keys; a key the account saved is charged to that account instead.
    const ownKey = modelSelection.cloud ? providerKey(req, modelSelection) : undefined;
    if (modelSelection.cloud && !ownKey) store.reserveLiveRun(req.workspace);
    running.add(key);
    const onEvent = req.body.stream ? event => sseSend(res, event.type, event) : undefined;
    if (req.body.stream) openSse(res);
    const stopHeartbeat = req.body.stream ? sseHeartbeat(res) : null;
    try {
      await rag.ready();
      const context = history.filter(turn => (turn.product || 'daily') === product);
      const output = await agent({ skill, message, history: context, product, modelSelection, providerKey: ownKey, onEvent, searchBrand: query => rag.search(query, product, req.workspace) });
      const turn = { ...output, ...(shared ? { draft: null } : {}), id: randomUUID(), message, product,
        sessionId: session.id, model: modelSelection, time: Date.now(),
        skill: { id: skill.id, name: skill.name, version: skill.version, ...(shared ? { shared: true, workflow: workflowFor(skill) } : {}) } };
      store.addTurn(req.workspace, req.actor.id, turn);
      if (req.body.stream) { sseSend(res, 'done', turn); res.end(); } else res.json(turn);
    } catch (error) {
      if (req.body.stream) { sseSend(res, 'error', { message: error.status ? error.message : '处理失败，请稍后再试。' }); res.end(); }
      else throw error;
    } finally {
      stopHeartbeat?.();
      running.delete(key);
    }
  });
  api.post('/skills/:id/fork', (req, res) => res.status(201).json(store.privateCopy(req.workspace, req.actor.id, req.params.id)));
  api.patch('/skills/:id', (req, res) => res.json(store.editPrivate(req.workspace, req.actor.id, req.params.id, req.body.baseVersion, patch(req.body))));
  api.post('/skills/:id/save-draft', (req, res) => res.json(store.saveDraft(req.workspace, req.actor.id, req.params.id,
    req.body.baseVersion, patch(req.body), requireText(req.body.sourceTurnId, '对话 ID', 60))));
  api.post('/skills/:id/proposals', (req, res) => {
    if (auth) throw new AppError(403, '全员共享由系统管理员发布。');
    const skill = store.getSkill(req.workspace, req.actor.id, req.params.id);
    if (skill.version !== req.body.baseVersion) throw new AppError(409, '草案依据的版本已变化。');
    const turnId = req.body.sourceTurnId;
    if (turnId && !store.turns(req.workspace, req.actor.id).some(turn => turn.id === turnId && turn.skill?.id === skill.id)) {
      throw new AppError(400, '草稿来源与当前 Skill 不匹配。');
    }
    res.status(201).json(store.propose(req.workspace, req.actor.id, skill, patch(req.body), turnId));
  });
  api.post('/proposals/:id/publish', (req, res) => {
    if (auth) throw new AppError(403, '请通过 Skill 管理发布全员共享版本。');
    res.json(store.publish(req.workspace, req.actor, req.params.id));
  });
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
  app.use((_req, res) => res.status(404).json({ error: '未找到接口。' }));
  // Provider errors can echo a key, so log text is redacted before it reaches the console.
  const redact = text => text.replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]{8,}/g, '[redacted]');
  app.use((error, req, res, _next) => {
    if (!error.status || error.status >= 500) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
      console.error(redact(`${req.method} ${req.originalUrl} ${error.status || 500} ${detail}`));
    }
    res.status(error.status || 500).json({ error: error.status ? error.message : '处理失败，请稍后再试。' });
  });
  return app;
}
