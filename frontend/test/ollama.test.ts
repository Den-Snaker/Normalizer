import { expect, it, vi } from 'vitest';
import { getDbConfig } from '../services/db';
import { requestOllama } from '../services/ollama';

it('routes local generation to /api/generate without any cloud key', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ response: 'OK' }));
  const config = {
    ...getDbConfig().llm, ollamaMode: 'local' as const, ollamaEndpoint: 'http://127.0.0.1:11435/',
    ollamaLocalModel: 'test-local', ollamaCloudApiKey: 'test-secret',
  };
  await expect(requestOllama(config, { prompt: 'test', format: 'json' })).resolves.toEqual({ response: 'OK' });
  const [url, options] = vi.mocked(fetch).mock.calls[0];
  expect(url).toBe('http://127.0.0.1:11435/api/generate');
  expect(JSON.parse(String(options?.body))).toEqual({ model: 'test-local', prompt: 'test', format: 'json', stream: false });
});

it('routes cloud generation through the configured backend and keeps JSON mode', async () => {
  vi.stubEnv('VITE_API_URL', '/api');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ response: '{}', token_usage: 'K_1+P_1=T_2' }));
  const config = {
    ...getDbConfig().llm, ollamaMode: 'cloud' as const, ollamaCloudModel: 'test-cloud', ollamaCloudApiKey: 'test-secret',
  };
  await requestOllama(config, { prompt: 'test', format: 'json', images: ['dGVzdA=='] });
  const [url, options] = vi.mocked(fetch).mock.calls[0];
  expect(url).toBe('/api/ollama/generate');
  expect(JSON.parse(String(options?.body))).toEqual({
    model: 'test-cloud', prompt: 'test', format: 'json', images: ['dGVzdA=='], stream: false, api_key: 'test-secret',
  });
});

it('does not send a cloud request when the key is blank', async () => {
  const config = { ...getDbConfig().llm, ollamaMode: 'cloud' as const, ollamaCloudApiKey: '  ' };
  await expect(requestOllama(config, { prompt: 'test' })).rejects.toThrow('API ключ Ollama Cloud');
  expect(fetch).not.toHaveBeenCalled();
});
