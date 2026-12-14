import { createServer } from 'node:http';
import next from 'next';
import { createVault, loadMasterKey } from './src/security.js';
import { createBlobStore } from './src/blob-store.js';
import { createApp } from './src/app.js';
import { createNovelAgent } from './src/novel.js';
import { createNovelLibrary } from './src/novel-library.js';
import { initPgSchema, pgEnabled } from './src/infra/pg.js';

if (pgEnabled()) {
  const pgInfo = await initPgSchema();
  console.log('[server] PostgreSQL + pgvector initialized:', pgInfo);
}

const port = Number(process.env.PORT || 3400);
const host = process.env.HOST || '127.0.0.1';
const novelPath = process.env.ANC_NOVEL_DB;
const localModels = (process.env.ANC_OLLAMA_MODELS || '').split(',').map(id => id.trim()).filter(Boolean);
if ((novelPath || localModels.length) && !['127.0.0.1', '::1', 'localhost'].includes(host)) {
  throw new Error('本地小说库需要在回环地址启动 ANC。');
}
const blobs = createBlobStore();
const novelLibrary = novelPath && createNovelLibrary({
  path: process.env.ANC_NOVEL_LIBRARY || `${novelPath}.library`,
  blobs,
});
const novel = novelPath && createNovelAgent({
  path: novelPath, localModels, enabledSkills: ['novel-craft-analysis'],
  modelId: process.env.ANC_NOVEL_MODEL || 'qwen3:4b-instruct-2507-q4_K_M',
  library: novelLibrary,
});
const keyPath = process.env.ANC_CREDENTIAL_KEY_FILE || (
  process.env.ANC_DB && process.env.ANC_DB !== ':memory:' ? process.env.ANC_DB + '.credential-key' : '.data/anc-credential.key'
);
const auth = { publicOrigin: process.env.ANC_PUBLIC_ORIGIN,
  allowGuest: process.env.ANC_REQUIRE_LOGIN !== '1',
  vault: createVault(loadMasterKey(keyPath, process.env.ANC_CREDENTIAL_MASTER_KEY)) };
const api = createApp({ novel, novelLibrary, blobs, localModels, auth });
const frontend = next({ dev: process.env.NODE_ENV !== 'production', hostname: host, port });
const handleFrontend = frontend.getRequestHandler();
await frontend.prepare();

createServer((req, res) => {
  const path = req.url.split('?', 1)[0];
  if (path === '/api' || path.startsWith('/api/')) return api(req, res);
  return handleFrontend(req, res);
}).listen(port, host, () => {
  console.log(`ANC Agent at http://localhost:${port}`);
});
