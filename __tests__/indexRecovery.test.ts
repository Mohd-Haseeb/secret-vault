const mockStore = new Map<string, string>();
let mockFailKey: string | null = null;
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (key === mockFailKey) throw new Error('keystore hiccup');
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));

import {
  inspectIndexForRecovery,
  loadVaultIndex,
  recoverVaultIndex,
  resetIndexCacheForTests,
  saveSecretEntries,
  saveSecretEntry,
} from '../src/storage/vaultStorage';

const INDEX = 'local-secret-vault.index';
const PREVIOUS = 'local-secret-vault.index.previous';
const CORRUPT = 'local-secret-vault.index.corrupt';
const base = {
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const entry = (id: string) => ({ ...base, id, label: id, secret: `pw-${id}` });

beforeEach(() => {
  mockStore.clear();
  mockFailKey = null;
  resetIndexCacheForTests();
});

describe('index copy', () => {
  it('writes the copy after the primary, with the same content', async () => {
    const order: string[] = [];
    const store = jest.requireMock('expo-secure-store');
    store.setItemAsync.mockClear();
    await saveSecretEntry(entry('a'));
    for (const call of store.setItemAsync.mock.calls) order.push(call[0]);
    expect(order.indexOf(PREVIOUS)).toBeGreaterThan(order.indexOf(INDEX));
    expect(mockStore.get(PREVIOUS)).toBe(mockStore.get(INDEX));
  });

  it('does not fail the save when the copy cannot be written', async () => {
    mockFailKey = PREVIOUS;
    await expect(saveSecretEntry(entry('a'))).resolves.toBeUndefined();
    expect((await loadVaultIndex()).entries).toHaveLength(1);
  });

  it('never copies an index that failed to parse', async () => {
    mockStore.set(INDEX, '{not json');
    await expect(saveSecretEntry(entry('a'))).rejects.toThrow();
    expect(mockStore.has(PREVIOUS)).toBe(false);
    expect(mockStore.get(INDEX)).toBe('{not json');
  });
});

const SAVED = 'local-secret-vault.index.previous.saved';
const copyWrites = () =>
  jest.requireMock('expo-secure-store').setItemAsync.mock.calls.filter((c: unknown[]) => c[0] === PREVIOUS).length;

describe('copy refresh policy', () => {
  afterEach(() => jest.restoreAllMocks());

  it('copies when the entry set changes, not for metadata patches', async () => {
    const { patchSecretMetadata, deleteSecretEntry } = require('../src/storage/vaultStorage');
    jest.requireMock('expo-secure-store').setItemAsync.mockClear();
    await saveSecretEntry(entry('a'));
    await saveSecretEntry(entry('b'));
    expect(copyWrites()).toBe(2);
    await patchSecretMetadata([{ id: 'a', patch: { pinned: true } }]);
    await patchSecretMetadata([{ id: 'b', patch: { lastViewedAt: '2026-02-01T00:00:00.000Z' } }]);
    expect(copyWrites()).toBe(2);
    // The primary still has the patch; the copy is the older (still good) one.
    expect(mockStore.get(INDEX)).not.toBe(mockStore.get(PREVIOUS));
    await saveSecretEntry(entry('b')); // same ids: no refresh
    expect(copyWrites()).toBe(2);
    await deleteSecretEntry('a');
    expect(copyWrites()).toBe(3);
    expect(mockStore.get(PREVIOUS)).toBe(mockStore.get(INDEX));
  });

  it('refreshes a copy older than ten minutes', async () => {
    const { patchSecretMetadata } = require('../src/storage/vaultStorage');
    const now = jest.spyOn(Date, 'now');
    now.mockReturnValue(1_000_000);
    await saveSecretEntry(entry('a'));
    jest.requireMock('expo-secure-store').setItemAsync.mockClear();
    now.mockReturnValue(1_000_000 + 9 * 60_000);
    await patchSecretMetadata([{ id: 'a', patch: { pinned: true } }]);
    expect(copyWrites()).toBe(0);
    now.mockReturnValue(1_000_000 + 11 * 60_000);
    await patchSecretMetadata([{ id: 'a', patch: { pinned: false } }]);
    expect(copyWrites()).toBe(1);
    expect(mockStore.get(PREVIOUS)).toBe(mockStore.get(INDEX));
  });

  it('retries the copy after a failed copy write', async () => {
    mockFailKey = PREVIOUS;
    await saveSecretEntry(entry('a'));
    mockFailKey = null;
    const { patchSecretMetadata } = require('../src/storage/vaultStorage');
    await patchSecretMetadata([{ id: 'a', patch: { pinned: true } }]);
    expect(mockStore.get(PREVIOUS)).toBe(mockStore.get(INDEX));
  });
});

describe('missing index', () => {
  it('a new install (no copy) is healthy and empty', async () => {
    expect((await loadVaultIndex()).entries).toEqual([]);
    expect((await inspectIndexForRecovery()).state).toBe('healthy');
    await saveSecretEntry(entry('a'));
    expect((await loadVaultIndex()).entries).toHaveLength(1);
  });

  it('a missing primary with a copy that has entries is recoverable, and saves refuse', async () => {
    await saveSecretEntry(entry('a'));
    mockStore.delete(INDEX);
    resetIndexCacheForTests();
    await expect(loadVaultIndex()).rejects.toThrow();
    await expect(saveSecretEntry(entry('z'))).rejects.toThrow();
    expect(await inspectIndexForRecovery()).toEqual({ state: 'missing', hasPreviousCopy: true, previousCopyEntries: 1 });
    await recoverVaultIndex('previous');
    expect((await loadVaultIndex()).entries.map((e) => e.id)).toEqual(['a']);
  });

  it('an empty copy does not make a missing primary an error', async () => {
    mockStore.set(PREVIOUS, '[]');
    expect((await loadVaultIndex()).entries).toEqual([]);
    expect((await inspectIndexForRecovery()).state).toBe('healthy');
  });
});

describe('recovery keeps the only good copy', () => {
  it('empty/backup rotate index.previous to index.previous.saved before the next save', async () => {
    await saveSecretEntry(entry('a'));
    await saveSecretEntry(entry('b'));
    const good = mockStore.get(PREVIOUS)!;
    mockStore.set(INDEX, '{broken');
    resetIndexCacheForTests();
    await recoverVaultIndex('empty');
    expect(mockStore.get(SAVED)).toBe(good);
    await saveSecretEntry(entry('n'));
    expect(mockStore.get(PREVIOUS)).not.toBe(good);
    expect(mockStore.get(SAVED)).toBe(good);
  });

  it('works from the missing state, and a later empty copy does not displace the saved one', async () => {
    await saveSecretEntry(entry('a'));
    const good = mockStore.get(PREVIOUS)!;
    mockStore.delete(INDEX);
    resetIndexCacheForTests();
    await recoverVaultIndex('backup');
    expect(mockStore.get(SAVED)).toBe(good);
    expect((await loadVaultIndex()).entries).toEqual([]);
    mockStore.set(INDEX, '{broken2');
    resetIndexCacheForTests();
    await recoverVaultIndex('empty'); // copy is [] now or older: saved stays
    expect(mockStore.get(SAVED)).toBe(good);
  });

  it('the previous option leaves no saved slot', async () => {
    await saveSecretEntry(entry('a'));
    mockStore.set(INDEX, '{broken');
    resetIndexCacheForTests();
    await recoverVaultIndex('previous');
    expect(mockStore.has(SAVED)).toBe(false);
  });
});

describe('recovery', () => {
  async function corrupt() {
    await saveSecretEntry(entry('a'));
    await saveSecretEntry(entry('b'));
    const good = mockStore.get(INDEX)!;
    mockStore.set(INDEX, '{broken');
    resetIndexCacheForTests();
    return good;
  }

  it('refuses to overwrite a corrupt index on normal writes', async () => {
    await corrupt();
    await expect(saveSecretEntries([entry('c')])).rejects.toThrow();
    expect(mockStore.get(INDEX)).toBe('{broken');
  });

  it('reports corrupt state and the copy', async () => {
    await corrupt();
    expect(await inspectIndexForRecovery()).toEqual({
      state: 'corrupt',
      hasPreviousCopy: true,
      previousCopyEntries: 2,
    });
  });

  it('use the last good copy: keeps the corrupt index aside', async () => {
    const good = await corrupt();
    await recoverVaultIndex('previous');
    expect(mockStore.get(CORRUPT)).toBe('{broken');
    expect(mockStore.get(INDEX)).toBe(good);
    expect((await loadVaultIndex()).entries.map((e) => e.id).sort()).toEqual(['a', 'b']);
  });

  it('refuses the copy option when the copy is missing or broken', async () => {
    await corrupt();
    mockStore.set(PREVIOUS, 'nope');
    await expect(recoverVaultIndex('previous')).rejects.toThrow();
    expect(mockStore.get(INDEX)).toBe('{broken');
    expect(mockStore.has(CORRUPT)).toBe(false);
  });

  it('empty start keeps the corrupt index aside and values untouched', async () => {
    await corrupt();
    await recoverVaultIndex('empty');
    expect(mockStore.get(CORRUPT)).toBe('{broken');
    expect((await loadVaultIndex()).entries).toEqual([]);
    expect(mockStore.get('local-secret-vault.secret.a')).toBe('pw-a');
  });

  it('restore path: after reset, saving restored entries works', async () => {
    await corrupt();
    await recoverVaultIndex('backup');
    await saveSecretEntries([entry('x'), entry('y')]);
    expect((await loadVaultIndex()).entries.map((e) => e.id).sort()).toEqual(['x', 'y']);
    expect(mockStore.get(CORRUPT)).toBe('{broken');
  });

  it('rotates an earlier aside copy instead of dropping it', async () => {
    await corrupt();
    await recoverVaultIndex('empty');
    mockStore.set(INDEX, '[bad');
    resetIndexCacheForTests();
    await recoverVaultIndex('empty');
    expect(mockStore.get(CORRUPT)).toBe('[bad');
    expect(mockStore.get(CORRUPT + '.older')).toBe('{broken');
  });

  it('refuses a healthy index and a failed aside write', async () => {
    await saveSecretEntry(entry('a'));
    await expect(recoverVaultIndex('empty')).rejects.toThrow();
    mockStore.set(INDEX, '{broken');
    mockFailKey = CORRUPT;
    await expect(recoverVaultIndex('empty')).rejects.toThrow();
    expect(mockStore.get(INDEX)).toBe('{broken');
  });
});
