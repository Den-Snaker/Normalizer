import type { LLMConfig } from '../types';
import { getApiUrl } from './db';

type GenerateBody = {
  prompt: string;
  images?: string[];
  options?: Record<string, unknown>;
  format?: 'json';
};

type GenerateResponse = {
  response: string;
  token_usage?: string;
  prompt_eval_count?: number;
  eval_count?: number;
};

/** Local Ollama is addressed directly; only cloud requests use the FastAPI proxy. */
export async function requestOllama(
  config: LLMConfig,
  body: GenerateBody,
  signal?: AbortSignal,
): Promise<GenerateResponse> {
  const cloud = config.ollamaMode === 'cloud';
  const base = cloud ? getApiUrl() : (config.ollamaEndpoint.trim() || 'http://localhost:11434');
  const model = cloud ? config.ollamaCloudModel : config.ollamaLocalModel;
  if (!model) throw new Error('Модель Ollama не выбрана.');
  const key = cloud ? config.ollamaCloudApiKey.trim() : '';
  if (cloud && !key) throw new Error('API ключ Ollama Cloud не указан. Введите ключ в настройках.');

  const response = await fetch(`${base.replace(/\/+$/, '')}${cloud ? '/ollama/generate' : '/api/generate'}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, model, stream: false, ...(key ? { api_key: key } : {}) }),
    signal,
  });
  if (!response.ok) throw new Error(`Ошибка Ollama (HTTP ${response.status})`);
  const data = await response.json();
  if (typeof data?.response !== 'string') throw new Error('Некорректный ответ Ollama');
  return data;
}
