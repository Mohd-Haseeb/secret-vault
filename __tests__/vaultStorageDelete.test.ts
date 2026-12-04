const mockStore = new Map<string, string>();
let mockFailDelete = false;
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    if (mockFailDelete) throw new Error('keystore hiccup');
    mockStore.delete(key);
  }),
}));

import {
  deleteSecretEntry,
  loadSecretSummaries,
  resetIndexCacheForTests,
  saveSecretEntry,
} from '../src/storage/vaultStorage';
import { readEntriesForBackup } from '../src/vault/backupRead';

const base = {
  id: 'p1',
  label: 'Example passkey',
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

beforeEach(() => {
  mockStore.clear();
  mockFailDelete = false;
  resetIndexCacheForTests();
});

describe('deleteSecretEntry ordering', () => {
  it('removes the index entry even when deleting the values fails (no listed entry without a value)', async () => {
    await saveSecretEntry({ ...base, secret: 'value' });
    mockFailDelete = true;
    await expect(deleteSecretEntry('p1')).rejects.toThrow();
    expect(await loadSecretSummaries()).toEqual([]);
  });
});

describe('backup read of a passkey whose key is missing', () => {
  it('skips it instead of blocking (or poisoning) the backup', async () => {
    await saveSecretEntry({ ...base, kind: 'passkey', secret: '' });
    await saveSecretEntry({ ...base, id: 'l1', label: 'Login', secret: 'pw' });
    const result = await readEntriesForBackup(await loadSecretSummaries());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.entries.map((e) => e.summary.id)).toEqual(['l1']);
  });
});
