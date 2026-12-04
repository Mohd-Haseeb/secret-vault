const mockStore = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));

import * as SecureStore from 'expo-secure-store';
import {
  deleteSecretEntry,
  loadPasswordHistory,
  loadProtectedSecretValue,
  loadSecretFields,
  loadSecretSummaries,
  loadTotpUri,
  patchSecretMetadata,
  saveSecretEntries,
  saveSecretEntry,
  updateSecretMetadata,
  resetIndexCacheForTests,
} from '../src/storage/vaultStorage';

const base = {
  id: 'e1',
  label: 'Bank',
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('vaultStorage extended keys', () => {
  beforeEach(() => {
    mockStore.clear();
    resetIndexCacheForTests();
  });

  it('mockStores fields, totp and history under separate keys, never in the index', async () => {
    await saveSecretEntry({
      ...base,
      kind: 'card',
      secretFieldKeys: ['cvv'],
      hasTotp: true,
      secret: '4111',
      secretFields: [
        { key: 'cvv', label: 'CVV', value: '123' },
        { key: 'pin', label: 'PIN', value: '' },
      ],
      totp: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
      history: Array.from({ length: 12 }, (_, i) => ({
        value: `old${i}`,
        replacedAt: '2026-01-01T00:00:00.000Z',
      })),
    });

    expect(mockStore.get('local-secret-vault.secret.e1')).toBe('4111');
    expect(await loadSecretFields('e1')).toEqual([
      { key: 'cvv', label: 'CVV', value: '123' },
    ]);
    expect(await loadTotpUri('e1')).toContain('JBSWY3DPEHPK3PXP');
    const history = await loadPasswordHistory('e1');
    expect(history).toHaveLength(10);
    expect(history[0].value).toBe('old0');

    const index = mockStore.get('local-secret-vault.index')!;
    expect(index).not.toContain('4111');
    expect(index).not.toContain('123"');
    expect(index).not.toContain('JBSWY3DP');
    expect(index).not.toContain('old0');
    expect(index).toContain('secretFieldKeys');
  });

  it('leaves untouched keys alone when parts are undefined and deletes when empty', async () => {
    await saveSecretEntry({
      ...base,
      secret: 'a',
      totp: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
      history: [{ value: 'h', replacedAt: base.createdAt }],
    });
    await saveSecretEntry({ ...base, secret: 'b' });
    expect(await loadTotpUri('e1')).not.toBeNull();
    expect(await loadPasswordHistory('e1')).toHaveLength(1);
    await saveSecretEntry({ ...base, secret: 'b', totp: null, history: [] });
    expect(await loadTotpUri('e1')).toBeNull();
    expect(await loadPasswordHistory('e1')).toEqual([]);
  });

  it('deletes every key of an entry', async () => {
    await saveSecretEntry({
      ...base,
      secret: 'a',
      secretFields: [{ key: 'k', label: 'K', value: 'v' }],
      totp: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
      history: [{ value: 'h', replacedAt: base.createdAt }],
    });
    await deleteSecretEntry('e1');
    expect([...mockStore.keys()].sort()).toEqual([
      'local-secret-vault.index',
      'local-secret-vault.index.previous',
    ]);
    expect(await loadSecretSummaries()).toEqual([]);
  });

  it('is backward compatible with old entries and preserves unknown metadata', async () => {
    mockStore.set(
      'local-secret-vault.index',
      JSON.stringify([{ ...base, futureField: 42 }]),
    );
    mockStore.set('local-secret-vault.secret.e1', 'pw');
    expect(await loadProtectedSecretValue('e1')).toBe('pw');
    expect(await loadSecretFields('e1')).toEqual([]);
    expect(await loadTotpUri('e1')).toBeNull();
    expect(await loadPasswordHistory('e1')).toEqual([]);

    const [entry] = await loadSecretSummaries();
    await updateSecretMetadata({ ...entry, lastViewedAt: '2026-02-02T00:00:00.000Z' });
    const raw = JSON.parse(mockStore.get('local-secret-vault.index')!);
    expect(raw[0].futureField).toBe(42);
    expect(raw[0].lastViewedAt).toBe('2026-02-02T00:00:00.000Z');
    expect(raw[0].updatedAt).toBe(base.updatedAt);
  });

  it('reads the index from secure storage once, then serves writes from memory', async () => {
    await saveSecretEntry({ ...base, secret: 'pw' });
    const getItem = SecureStore.getItemAsync as jest.Mock;
    getItem.mockClear();

    const [entry] = await loadSecretSummaries();
    await updateSecretMetadata({ ...entry, pinned: true });
    await updateSecretMetadata({ ...entry, pinned: true, lastCopiedAt: '2026-03-03T00:00:00.000Z' });

    const indexReads = getItem.mock.calls.filter(([key]) => key === 'local-secret-vault.index');
    expect(indexReads).toHaveLength(0);
    const raw = JSON.parse(mockStore.get('local-secret-vault.index')!);
    expect(raw[0].pinned).toBe(true);
    expect(raw[0].lastCopiedAt).toBe('2026-03-03T00:00:00.000Z');
  });

  it('re-reads the index after a failed index write', async () => {
    await saveSecretEntry({ ...base, secret: 'pw' });
    const setItem = SecureStore.setItemAsync as jest.Mock;
    setItem.mockImplementationOnce(async () => {
      throw new Error('keystore busy');
    });
    const [entry] = await loadSecretSummaries();
    await expect(updateSecretMetadata({ ...entry, pinned: true })).rejects.toThrow('keystore busy');

    const getItem = SecureStore.getItemAsync as jest.Mock;
    getItem.mockClear();
    const [reloaded] = await loadSecretSummaries();
    expect(reloaded.pinned).toBe(false);
    expect(getItem).toHaveBeenCalledWith('local-secret-vault.index', expect.anything());
  });

  it('saves many entries with one index write', async () => {
    await saveSecretEntry({ ...base, id: 'old', label: 'Old', secret: 'x' });
    const setItem = SecureStore.setItemAsync as jest.Mock;
    setItem.mockClear();

    await saveSecretEntries([
      { ...base, id: 'a', label: 'A', secret: 'pa', totp: 'otpauth://totp/A?secret=JBSWY3DPEHPK3PXP' },
      { ...base, id: 'b', label: 'B', secret: 'pb' },
    ]);

    const indexWrites = setItem.mock.calls.filter(([key]) => key === 'local-secret-vault.index');
    expect(indexWrites).toHaveLength(1);
    expect(JSON.parse(mockStore.get('local-secret-vault.index')!).map((e: { id: string }) => e.id)).toEqual([
      'a',
      'b',
      'old',
    ]);
    expect(mockStore.get('local-secret-vault.secret.a')).toBe('pa');
    expect(mockStore.get('local-secret-vault.secret.b')).toBe('pb');
    expect(mockStore.get('local-secret-vault.totp.a')).toContain('otpauth://');
  });

  it('applies metadata patches on top of queued writes instead of stale snapshots', async () => {
    await saveSecretEntry({ ...base, secret: 'pw' });
    // A rename is queued, then a "last viewed" patch from a stale snapshot.
    await Promise.all([
      saveSecretEntry({ ...base, label: 'Bank (renamed)', secret: 'pw' }),
      patchSecretMetadata([{ id: 'e1', patch: { lastViewedAt: '2026-04-04T00:00:00.000Z' } }]),
    ]);
    const [entry] = await loadSecretSummaries();
    expect(entry.label).toBe('Bank (renamed)');
    expect(entry.lastViewedAt).toBe('2026-04-04T00:00:00.000Z');
  });

  it('never writes secret material through a metadata patch', async () => {
    await saveSecretEntry({ ...base, secret: 'pw' });
    await patchSecretMetadata([
      { id: 'e1', patch: { pinned: true, secret: 'leak' } as never },
      { id: 'unknown', patch: { pinned: true } },
    ]);
    const raw = mockStore.get('local-secret-vault.index')!;
    expect(raw).not.toContain('leak');
    expect(JSON.parse(raw)).toHaveLength(1);
  });
});
