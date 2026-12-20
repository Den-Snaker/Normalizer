import { beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRemoteDatabase, getApiUrl, getDbConfig, importConfigFromText, saveDbConfig } from '../services/db';

const storageKey = 'ktru_db_config_enc';
const encode = (value: object) => btoa(encodeURIComponent(JSON.stringify(value)));
const decode = (value: string) => JSON.parse(decodeURIComponent(atob(value)));

beforeEach(async () => {
  const config = getDbConfig();
  await saveDbConfig({
    ...config, ktru44Token: '', ktru44ShortToken: '',
    llm: { ...config.llm, googleApiKey: '', openrouterApiKey: '', ollamaCloudApiKey: '' },
  });
  localStorage.clear();
});

describe('storage and API requests', () => {
  it('keeps new API keys in the tab and strips them from persisted settings', async () => {
    const defaults = getDbConfig();
    await saveDbConfig({
      ...defaults, ktru44Token: 'test-token', ktru44ShortToken: 'test-short-token',
      llm: { ...defaults.llm, googleApiKey: 'test-google', openrouterApiKey: 'test-openrouter',
        ollamaCloudApiKey: 'test-ollama' },
    });
    const text = localStorage.getItem(storageKey)!;
    expect(decode(text)).toMatchObject({
      ktru44Token: '', ktru44ShortToken: '',
      llm: { googleApiKey: '', openrouterApiKey: '', ollamaCloudApiKey: '' },
    });
    expect(getDbConfig().llm.googleApiKey).toBe('test-google');
    expect(getDbConfig().ktru44Token).toBe('test-token');
  });

  it('strips old secrets and ignores the legacy external proxy on read and import', async () => {
    const legacy = encode({
      host: '127.0.0.1', port: '8001', useProxy: true,
      ktru44ShortToken: 'legacy-token', llm: { googleApiKey: 'legacy-key' },
    });
    localStorage.setItem(storageKey, legacy);

    expect(getApiUrl()).toBe('http://127.0.0.1:8001');
    const config = getDbConfig();
    expect(config.llm.googleApiKey).toBe('');
    expect(config.llm.ollamaEndpoint).toBe('http://localhost:11434');
    expect(decode(localStorage.getItem(storageKey)!)).not.toHaveProperty('useProxy');
    expect(importConfigFromText(legacy).ktru44ShortToken).toBe('');
    expect(importConfigFromText(legacy).llm.googleApiKey).toBe('');
  });

  it('uses the same-origin prefix from the public build config', () => {
    vi.stubEnv('VITE_API_URL', '/api/');
    expect(getApiUrl()).toBe('/api');
  });

  it('does not report a rejected remote deletion as successful', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(clearRemoteDatabase()).rejects.toThrow('HTTP 503');
    expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/\/database\/clear$/), { method: 'DELETE' });
  });
});
