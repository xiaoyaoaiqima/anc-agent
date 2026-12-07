import { tmpdir } from 'node:os';
import { cpus } from 'node:os';
import { join, resolve } from 'node:path';

export const EMBEDDING_MODEL = 'Xenova/bge-small-zh-v1.5';
export const EMBEDDING_SIZE = 512;
// CPU-bound WASM inference: batches scale with cores, bounded for memory safety.
export const EMBED_BATCH = Math.min(24, Math.max(8, cpus().length * 2));
let encoder;

async function loadEncoder() {
  const { env, pipeline } = await import('@huggingface/transformers');
  // Vercel instances get a read-only bundle and a temporary /tmp, so each cold start fetches the model again.
  env.cacheDir = resolve(process.env.ANC_MODEL_CACHE || (process.env.VERCEL ? join(tmpdir(), 'anc-models') : '.data/models'));
  env.backends.onnx.logLevel = 'error';
  return pipeline('feature-extraction', EMBEDDING_MODEL, { dtype: 'q8', revision: '75c43b069aac4d136ba6bc1122f995fedcfd2781' });
}

export function prepareEmbeddings() {
  if (!encoder) encoder = loadEncoder().catch(error => { encoder = undefined; throw error; });
  return encoder;
}

export async function embedTexts(texts, { query = false } = {}) {
  if (!texts.length) return [];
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
