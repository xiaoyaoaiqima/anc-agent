import { tmpdir, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { AppError } from './store.js';

export const EMBEDDING_MODEL = 'Xenova/bge-small-zh-v1.5';
export const EMBEDDING_SIZE = Number(process.env.EMBEDDING_DIMENSIONS || 512);
// CPU-bound WASM inference: batches scale with cores, bounded for memory safety.
export const EMBED_BATCH = Math.min(24, Math.max(8, cpus().length * 2));
const API_BATCH = Number(process.env.EMBEDDING_API_BATCH || 10);

let encoder;

export function embeddingConfig(override = null) {
  if (override?.apiKey) {
    const isSiliconFlow = override.provider === 'siliconflow';
    const baseUrl = (
      override.baseUrl
      || (isSiliconFlow ? 'https://api.siliconflow.cn/v1' : 'https://dashscope.aliyuncs.com/compatible-mode/v1')
    ).replace(/\/+$/, '');
    const model = override.model || (isSiliconFlow ? 'BAAI/bge-m3' : 'text-embedding-v3');
    const dimensions = Number(override.dimensions || (model === 'BAAI/bge-m3' ? 1024 : 512));
    const supportsDimensions = model.startsWith('text-embedding-v3') || model.startsWith('text-embedding-3');
    return {
      mode: 'api',
      provider: isSiliconFlow ? 'siliconflow' : 'dashscope',
      baseUrl,
      apiKey: override.apiKey,
      model,
      dimensions,
      supportsDimensions,
    };
  }
  const dashscopeKey = process.env.DASHSCOPE_API_KEY?.trim();
  const siliconflowKey = process.env.SILICONFLOW_API_KEY?.trim();
  const explicitKey = process.env.EMBEDDING_API_KEY?.trim();
  const apiKey = explicitKey || dashscopeKey || siliconflowKey || '';
  if (!apiKey) {
    return { mode: 'local', provider: 'huggingface', model: EMBEDDING_MODEL, dimensions: EMBEDDING_SIZE };
  }
  const isSiliconFlow = !dashscopeKey && Boolean(siliconflowKey) && !process.env.EMBEDDING_API_BASE;
  const baseUrl = (
    process.env.EMBEDDING_API_BASE
    || (isSiliconFlow ? 'https://api.siliconflow.cn/v1' : 'https://dashscope.aliyuncs.com/compatible-mode/v1')
  ).replace(/\/+$/, '');
  const model = process.env.EMBEDDING_MODEL
    || (isSiliconFlow ? 'BAAI/bge-m3' : 'text-embedding-v3');
  const dimensions = Number(process.env.EMBEDDING_DIMENSIONS || (model === 'BAAI/bge-m3' ? 1024 : 512));
  const supportsDimensions = model.startsWith('text-embedding-v3') || model.startsWith('text-embedding-3');
  return {
    mode: 'api',
    provider: isSiliconFlow ? 'siliconflow' : 'dashscope',
    baseUrl,
    apiKey,
    model,
    dimensions,
    supportsDimensions,
  };
}

function l2Normalize(values) {
  const out = new Float32Array(values.length);
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) sumSq += values[i] * values[i];
  const norm = Math.sqrt(sumSq) || 1;
  for (let i = 0; i < values.length; i++) out[i] = values[i] / norm;
  return out;
}

async function fetchEmbeddingBatch(cfg, input, attempt = 0) {
  const body = {
    model: cfg.model,
    input,
    encoding_format: 'float',
    ...(cfg.supportsDimensions ? { dimensions: cfg.dimensions } : {}),
  };
  const res = await fetch(`${cfg.baseUrl}/embeddings`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 3) {
    await new Promise(r => setTimeout(r, 600 * (attempt + 1) ** 2));
    return fetchEmbeddingBatch(cfg, input, attempt + 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !Array.isArray(data.data)) {
    throw new Error(`Embedding API 失败 (${res.status}): ${data.error?.message || data.message || '未知错误'}`);
  }
  const sorted = [...data.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  return sorted.map(item => l2Normalize(item.embedding));
}

async function loadEncoder() {
  const { env, pipeline } = await import('@huggingface/transformers');
  env.cacheDir = resolve(process.env.ANC_MODEL_CACHE || (process.env.VERCEL ? join(tmpdir(), 'anc-models') : '.data/models'));
  env.backends.onnx.logLevel = 'error';
  return pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8', revision: '75c43b069aac4d136ba6bc1122f995fedcfd2781' });
}

export function prepareEmbeddings() {
  const cfg = embeddingConfig();
  if (cfg.mode === 'api') return Promise.resolve(cfg);
  if (!encoder) encoder = loadEncoder().catch(error => { encoder = undefined; throw error; });
  return encoder;
}

export async function validateEmbeddingCredential(provider, apiKey) {
  const cfg = embeddingConfig({ provider, apiKey });
  try {
    const vectors = await fetchEmbeddingBatch(cfg, ['OK']);
    if (!vectors.length || !vectors[0]?.length) {
      throw new AppError(502, 'Embedding 接口未返回有效向量，请稍后重试。');
    }
    return { model: cfg.model, checkedAt: Date.now() };
  } catch (err) {
    if (err instanceof AppError) throw err;
    const msg = String(err?.message || '');
    if (/401|invalid[_ ]api[_ ]key|unauthorized|authentication/i.test(msg)) {
      throw new AppError(422, '提供商拒绝了这个 API Key，请检查后重试。');
    }
    if (/402|insufficient|quota|balance|arrears/i.test(msg)) {
      throw new AppError(422, '账户余额或额度不足，未能完成校验。');
    }
    if (/429|rate[_ ]limit/i.test(msg)) {
      throw new AppError(429, '提供商限流，请稍后重试。');
    }
    if (/timeout|aborted/i.test(msg)) {
      throw new AppError(504, 'Embedding 校验超时，请稍后重试。');
    }
    throw new AppError(502, '无法连接 Embedding 提供商，请检查 Key 或稍后重试。');
  }
}

export async function embedTexts(texts, { query = false, embeddingOverride = null } = {}) {
  if (!texts.length) return [];
  const cfg = embeddingConfig(embeddingOverride);
  if (cfg.mode === 'api') {
    const rows = [];
    for (let start = 0; start < texts.length; start += API_BATCH) {
      const batch = texts.slice(start, start + API_BATCH);
      const vectors = await fetchEmbeddingBatch(cfg, batch);
      rows.push(...vectors);
    }
    return rows;
  }
  const extract = await prepareEmbeddings();
  const rows = [];
  for (let start = 0; start < texts.length; start += EMBED_BATCH) {
    const batch = texts.slice(start, start + EMBED_BATCH);
    const inputs = query ? batch.map(text => '为这个句子生成表示以用于检索相关文章：' + text) : batch;
    const tensor = await extract(inputs, { pooling: 'cls', normalize: true });
    if (tensor.dims[0] !== batch.length || tensor.dims[1] !== EMBEDDING_SIZE) throw new Error('Embedding 维度与索引不匹配。');
    for (let i = 0; i < batch.length; i++) {
      const offset = i * EMBEDDING_SIZE;
      rows.push(new Float32Array(tensor.data.slice(offset, offset + EMBEDDING_SIZE)));
    }
  }
  return rows;
}
