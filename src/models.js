import { InMemoryCredentialStore } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { ollamaBase } from './host.js';
import { AppError } from './store.js';

const scripted = { key: 'scripted', id: 'scripted', provider: 'anc-fixture', mode: 'scripted', name: '脚本模型' };
const remote = (provider, id, available) => ({
  key: `${provider}:${id}`, id, provider, mode: 'live', cloud: true, available,
  name: `${provider === 'deepseek' ? 'DeepSeek' : 'OpenAI'} · ${id}`,
});

export const localModel = id => ({
  key: `ollama:${id}`, id, provider: 'anc-ollama', mode: 'live', name: `Ollama · ${id}`,
});

export function createModelCatalog({ localModels = [], novelModel } = {}) {
  const deepseek = Boolean(process.env.DEEPSEEK_API_KEY);
  const preferredOpenai = process.env.ANC_OPENAI_MODEL || (!deepseek ? process.env.ANC_MODEL : undefined);
  const openaiModel = preferredOpenai || 'gpt-4.1-mini';
  const openai = Boolean(process.env.OPENAI_API_KEY && openaiModel);
  const preferredDeepseek = process.env.ANC_MODEL && deepseek ? process.env.ANC_MODEL : 'deepseek-flash';
  const cloud = [...new Set([preferredDeepseek, 'deepseek-flash', 'deepseek-v4-pro'])]
    .map(id => remote('deepseek', id, deepseek));
  cloud.push(remote('openai', openaiModel, openai));
  const local = [...new Set([...localModels, ...(novelModel ? [novelModel] : [])])].map(id => ({
    ...localModel(id), available: true, cloud: false,
  }));
  const brand = [{ ...scripted, available: true, cloud: false }, ...local, ...cloud];
  const novel = novelModel ? [...local, ...cloud] : null;
  const brandDefault = deepseek ? cloud[0] : openai && preferredOpenai ? cloud.at(-1) : brand[0];
  return {
    projects: {
      brand: { models: brand, defaultModel: brandDefault },
      ...(novel ? { novel: { models: novel, defaultModel: novel.find(model => model.id === novelModel && !model.cloud) } } : {}),
    },
  };
}

export async function createModelRuntime(provider, key) {
  const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null, refreshOnCreate: false });
  if (key) await runtime.setRuntimeApiKey(provider, key);
  return runtime;
}

export function requireModel(project, key) {
  const model = project.models.find(option => option.key === key);
  if (!model?.available) throw new AppError(409, '此模型当前不可用。请选择已配置的模型。');
  return model;
}

export function registerOllama(runtime, ids) {
  if (!ids.length) return;
  runtime.registerProvider('anc-ollama', {
    api: 'openai-completions', baseUrl: `${ollamaBase()}/v1`, apiKey: 'ollama',
    models: ids.map(id => ({ id, name: id, reasoning: false, input: ['text'], contextWindow: 8192, maxTokens: 1200,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      compat: { supportsStore: false, supportsDeveloperRole: false, supportsReasoningEffort: false, maxTokensField: 'max_tokens' } })),
  });
}

export async function validateModelCredential(provider, modelId, key, { createRuntime = createModelRuntime } = {}) {
  const signal = AbortSignal.timeout(12_000);
  function failure(error, aborted = false) {
    const diagnostic = typeof error === 'string' ? error : String(error?.status ?? '') + ' ' + (error?.message ?? '');
    if (signal.aborted || aborted || /timed? ?out|timeout/i.test(diagnostic)) {
      return new AppError(504, '模型校验超时，请稍后重试。');
    }
    if (/\b401\b|invalid[_ ]api[_ ]key|authentication fail|incorrect api key/i.test(diagnostic)) {
      return new AppError(422, '提供商拒绝了这个 API Key，请检查后重试。');
    }
    if (/\b402\b|insufficient[_ ](balance|quota)|billing/i.test(diagnostic)) {
      return new AppError(422, '提供商账户余额或额度不足，未能完成校验。');
    }
    if (/\b403\b|\b404\b|model_not_found|permission|access denied/i.test(diagnostic)) {
      return new AppError(422, '无法访问校验模型，请检查 API Key 的模型权限。');
    }
    if (/\b429\b|rate[_ ]limit/i.test(diagnostic)) return new AppError(429, '提供商限流，请稍后重试。');
    return new AppError(502, '未收到模型的有效回复，请检查网络或稍后重试。');
  }
  const runtime = await createRuntime(provider, key);
  const model = runtime.getModel(provider, modelId);
  if (!model) throw new AppError(503, 'Pi SDK 未找到校验模型，请检查服务端模型配置。');
  let answer;
  try {
    answer = await runtime.complete(model, {
      messages: [{ role: 'user', content: 'Reply only with OK.', timestamp: Date.now() }],
    }, {
      signal,
      maxTokens: 32,
      ...(provider === 'deepseek' ? { onPayload: payload => ({ ...payload, thinking: { type: 'disabled' } }) } : {}),
    });
  } catch (error) {
    throw failure(error);
  }
  if (answer.stopReason === 'error' || answer.stopReason === 'aborted' ||
    !answer.content.some(part => part.type === 'text' && part.text.trim())) {
    throw failure(answer.errorMessage, answer.stopReason === 'aborted');
  }
  return { model: model.id, checkedAt: Date.now() };
}
