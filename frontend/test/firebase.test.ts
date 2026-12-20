import { afterEach, expect, it, vi } from 'vitest';
import { deleteApp, getApps, initializeApp } from 'firebase/app';
import { addDoc, getDocs } from 'firebase/firestore/lite';
import { checkConnection, fetchDictionaryFromPostgres, fetchOrdersFromPostgres, getDbConfig, saveDbConfig, syncWithPostgres } from '../services/db';

vi.mock('firebase/firestore/lite', async importOriginal => {
  const sdk = await importOriginal<typeof import('firebase/firestore/lite')>();
  return {
    ...sdk,
    getDocs: vi.fn(async () => { throw new Error('Unmocked Firestore read'); }),
    addDoc: vi.fn(async () => { throw new Error('Unmocked Firestore write'); }),
  };
});

const config = (id: string) => ({
  ...getDbConfig(), type: 'firebase' as const, firebaseProjectId: id, firebaseApiKey: 'test-fixture',
});

afterEach(async () => {
  await saveDbConfig({ ...getDbConfig(), type: 'postgres_api' });
  await Promise.all(getApps().map(app => deleteApp(app)));
  vi.clearAllMocks();
});

it('uses the saved project, replaces only its own app on reconfiguration, and normalizes dictionary values', async () => {
  const unrelated = initializeApp({ projectId: 'unrelated-fixture' }, 'unrelated');
  vi.mocked(getDocs).mockResolvedValue({
    docs: [{ data: () => ({ category: 'ПК', fieldName: 'ОЗУ', isActive: true, values: ['8', '16'] }) }],
  } as any);
  await saveDbConfig(config('first-fixture'));
  await expect(fetchDictionaryFromPostgres()).resolves.toEqual([
    { category: 'ПК', fieldName: 'ОЗУ', isActive: true, values: '8; 16' },
  ]);
  const firstDb = vi.mocked(getDocs).mock.calls[0][0].firestore;
  expect(firstDb.app.options.projectId).toBe('first-fixture');

  await saveDbConfig(config('second-fixture'));
  await fetchDictionaryFromPostgres();
  expect(vi.mocked(getDocs).mock.calls[1][0].firestore.app.options.projectId).toBe('second-fixture');
  expect(getApps().map(app => app.options.projectId)).toEqual(['unrelated-fixture', 'second-fixture']);
  expect(getApps()).toContain(unrelated);
});

it('checks unsaved settings on their own project without replacing the active app', async () => {
  vi.mocked(getDocs).mockResolvedValue({ docs: [] } as any);
  await saveDbConfig(config('saved-fixture'));
  await fetchDictionaryFromPostgres();
  const active = getApps()[0];
  vi.mocked(getDocs).mockRejectedValueOnce({ code: 'permission-denied' });
  await expect(checkConnection(config('unsaved-fixture'))).resolves.toMatchObject({ ok: false });
  expect(vi.mocked(getDocs).mock.calls[1][0].firestore).not.toBe(vi.mocked(getDocs).mock.calls[0][0].firestore);
  expect(getApps()).toEqual([active]);
});

it('maps Firestore orders on read and passes the same document shape on write', async () => {
  await saveDbConfig(config('orders-fixture'));
  const order = { metadata: { processingId: 'fixture-1', timestamp: 100 }, items: [] };
  vi.mocked(getDocs).mockResolvedValue({ docs: [{ data: () => ({ ...order, createdAt: 123 }) }] } as any);
  await expect(fetchOrdersFromPostgres(0, 200)).resolves.toEqual([order]);
  vi.mocked(addDoc).mockResolvedValue({} as any);
  await expect(syncWithPostgres(order)).resolves.toBe(true);
  expect(vi.mocked(addDoc).mock.calls[0]).toEqual([
    expect.objectContaining({ path: 'orders' }), { ...order, createdAt: expect.any(Number) },
  ]);
});
