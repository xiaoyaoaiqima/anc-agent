import { cpus, totalmem } from 'node:os';

// Where the local model service lives; LAN deployments point ANC_OLLAMA_BASE elsewhere.
export const ollamaBase = () => process.env.ANC_OLLAMA_BASE || 'http://127.0.0.1:11434';

export function hostInfo() {
  // freemem is misleading on macOS (file caches count as used but are reclaimable),
  // so only total memory and cores are reported.
  return {
    cpu: cpus()[0]?.model?.trim() || process.arch,
    cores: cpus().length,
    ramGB: Math.round(totalmem() / 1073741824 * 10) / 10,
  };
}

const probeCache = { at: 0, ollama: null };
const sizes = new Map();

function gb(bytes) {
  return Math.round(bytes / 1073741824 * 10) / 10;
}

async function fetchJson(url, timeoutMs = 1500) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

// Ask the local model service which of the app's models are installed, and for
// the running ones, whether the weights sit in GPU memory. Pure data, injectable
// fetch, so it can be tested without a daemon.
export async function probeOllama(modelIds, { fetchImpl = fetch, base = ollamaBase() } = {}) {
  const reachable = { reachable: true, models: [] };
  try {
    const [tagResponse, psResponse] = await Promise.all([
      fetchImpl(`${base}/api/tags`),
      fetchImpl(`${base}/api/ps`),
    ]);
    const [tags, ps] = await Promise.all([tagResponse.json(), psResponse.json()]);
    const installed = new Map(tags.models.map(model => [model.name, model.size]));
    const loaded = new Map(ps.models.map(model => [model.name, model]));
    reachable.models = modelIds.map(id => {
      // "llama3.2" and "llama3.2:latest" name the same model depending on how it was pulled.
      const alias = installed.has(id) ? id : [...installed.keys()].find(name => name === `${id}:latest`);
      const sizeGB = alias ? gb(installed.get(alias)) : null;
      const running = loaded.get(id) ?? (alias ? loaded.get(`${id}:latest`) : undefined);
      if (sizeGB) sizes.set(id, sizeGB);
      const fits = !sizeGB || sizeGB <= gb(totalmem()) * 0.85;
      return {
        id,
        installed: Boolean(alias),
        loaded: Boolean(running),
        // On Metal the whole model reports as VRAM; a CPU share means partial offload.
        onGpu: running ? !running.size_vram || running.size_vram >= running.size * 0.95 : false,
        loadedGB: running ? gb(running.size_vram ?? running.size) : null,
        sizeGB,
        fits,
      };
    });
    return reachable;
  } catch (error) {
    if (process.env.ANC_DEBUG) console.error('ollama probe failed:', error);
    return { reachable: false, models: modelIds.map(id => ({ id, installed: false, loaded: false, onGpu: false, loadedGB: null, sizeGB: sizes.get(id) ?? null, fits: true })) };
  }
}

// Sync for snapshots: returns the last probe and refreshes in the background.
export function ollamaStatusSnapshot(modelIds) {
  if (!modelIds.length) return null;
  if (Date.now() - probeCache.at > 5000) {
    probeCache.at = Date.now();
    probeOllama(modelIds).then(ollama => { probeCache.ollama = ollama; }).catch(() => { probeCache.ollama = null; });
  }
  return probeCache.ollama;
}

// Latest known weight size of a local model, for timeout scaling.
export function cachedModelSizeGB(id) {
  return sizes.get(id) ?? null;
}
