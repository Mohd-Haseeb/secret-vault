jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

import * as SecureStore from 'expo-secure-store';
import {
  deleteSecretEntry,
  loadProtectedSecretValue,
  loadSecretSummaries,
  resetIndexCacheForTests,
  saveSecretEntry,
  updateSecretMetadata,
} from '../src/storage/vaultStorage';

const mockedSecureStore = SecureStore as jest.Mocked<typeof SecureStore>;

describe('vaultStorage', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    resetIndexCacheForTests();
  });

  it('loads, normalizes, and sorts secret summaries', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([
        {
          id: 'older',
          label: 'Older',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'newer',
          label: 'Newer',
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-01-03T00:00:00.000Z',
          tags: ['work'],
          pinned: true,
        },
        {
          invalid: true,
        },
      ]),
    );

    await expect(loadSecretSummaries()).resolves.toEqual([
      {
        id: 'newer',
        label: 'Newer',
        createdAt: '2026-01-02T00:00:00.000Z',
        updatedAt: '2026-01-03T00:00:00.000Z',
        tags: ['work'],
        pinned: true,
      },
      {
        id: 'older',
        label: 'Older',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        tags: [],
        collection: undefined,
        pinned: false,
      },
    ]);
  });

  it('stores secret values separately and updates the metadata index', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([
        {
          id: 'existing',
          label: 'Existing',
          tags: [],
          pinned: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
    );

    await saveSecretEntry({
      id: 'abc/123',
      label: 'Email',
      secret: 'super-secret',
      notes: 'Primary login',
      tags: ['work'],
      collection: 'Accounts',
      pinned: true,
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
    });

    expect(mockedSecureStore.setItemAsync).toHaveBeenNthCalledWith(
      1,
      'local-secret-vault.secret.abc_123',
      'super-secret',
      { keychainService: 'local-secret-vault' },
    );
    expect(mockedSecureStore.setItemAsync).toHaveBeenNthCalledWith(
      2,
      'local-secret-vault.index',
      JSON.stringify([
        {
          id: 'abc/123',
          label: 'Email',
          notes: 'Primary login',
          tags: ['work'],
          collection: 'Accounts',
          pinned: true,
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-01-03T00:00:00.000Z',
        },
        {
          id: 'existing',
          label: 'Existing',
          tags: [],
          pinned: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      ]),
      { keychainService: 'local-secret-vault' },
    );
  });

  it('deletes the secure value and removes the metadata entry', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([
        {
          id: 'remove-me',
          label: 'Old',
          tags: [],
          pinned: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
        {
          id: 'keep-me',
          label: 'Keep',
          tags: [],
          pinned: false,
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      ]),
    );

    await deleteSecretEntry('remove-me');

    expect(mockedSecureStore.deleteItemAsync).toHaveBeenCalledWith(
      'local-secret-vault.secret.remove-me',
      { keychainService: 'local-secret-vault' },
    );
    expect(mockedSecureStore.setItemAsync).toHaveBeenCalledWith(
      'local-secret-vault.index',
      JSON.stringify([
        {
          id: 'keep-me',
          label: 'Keep',
          tags: [],
          pinned: false,
          createdAt: '2026-01-02T00:00:00.000Z',
          updatedAt: '2026-01-02T00:00:00.000Z',
        },
      ]),
      { keychainService: 'local-secret-vault' },
    );
  });

  it('returns null when a protected secret read fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockedSecureStore.getItemAsync.mockRejectedValueOnce(new Error('boom'));

    await expect(loadProtectedSecretValue('missing')).resolves.toBeNull();
  });

  const baseEntry = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    label: id,
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  });

  it('loads old entries without login fields and entries with them', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([
        baseEntry('old'),
        baseEntry('login', { username: 'me', websites: ['github.com'] }),
        baseEntry('bad-login', { username: 5 }),
      ]),
    );

    const result = await loadSecretSummaries();
    expect(result.map((entry) => entry.id).sort()).toEqual(['login', 'old']);
    expect(result.find((entry) => entry.id === 'login')).toMatchObject({
      username: 'me',
      websites: ['github.com'],
    });
    expect(result.find((entry) => entry.id === 'old')?.username).toBeUndefined();
  });

  it('returns an empty list for display when the index read fails', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockedSecureStore.getItemAsync.mockRejectedValueOnce(new Error('keystore'));
    await expect(loadSecretSummaries()).resolves.toEqual([]);
  });

  it('does not overwrite the index when the index read fails during save', async () => {
    mockedSecureStore.getItemAsync.mockRejectedValueOnce(new Error('keystore'));

    await expect(
      saveSecretEntry({ ...baseEntry('new'), secret: 'x' }),
    ).rejects.toThrow('keystore');
    expect(mockedSecureStore.setItemAsync).not.toHaveBeenCalled();
  });

  it('does not overwrite the index when the index is corrupt', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce('{not json');
    await expect(
      saveSecretEntry({ ...baseEntry('new'), secret: 'x' }),
    ).rejects.toThrow();
    mockedSecureStore.getItemAsync.mockResolvedValueOnce('{"a":1}');
    await expect(deleteSecretEntry('x')).rejects.toThrow();
    expect(mockedSecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(mockedSecureStore.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('preserves entries that fail validation when writing', async () => {
    const invalid = { invalid: true, id: 42 };
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([baseEntry('keep'), invalid]),
    );

    await saveSecretEntry({ ...baseEntry('new'), secret: 'x' });

    const written = JSON.parse(
      mockedSecureStore.setItemAsync.mock.calls[1][1] as string,
    );
    expect(written.map((item: { id: unknown }) => item.id)).toEqual([
      'new',
      'keep',
      42,
    ]);
    expect(written[2]).toEqual(invalid);
  });

  it('serializes concurrent saves so both persist', async () => {
    let stored = '[]';
    mockedSecureStore.getItemAsync.mockImplementation(async (key) => {
      await Promise.resolve();
      return key === 'local-secret-vault.index' ? stored : null;
    });
    mockedSecureStore.setItemAsync.mockImplementation(async (key, value) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (key === 'local-secret-vault.index') stored = value;
    });

    await Promise.all([
      saveSecretEntry({ ...baseEntry('a'), secret: '1' }),
      saveSecretEntry({ ...baseEntry('b'), secret: '2' }),
    ]);

    expect(
      JSON.parse(stored)
        .map((item: { id: string }) => item.id)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  it('updateSecretMetadata rewrites only the index entry', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([baseEntry('a'), baseEntry('b')]),
    );

    await updateSecretMetadata({ ...baseEntry('b'), pinned: true } as never);

    // The index, then its last-known-good copy.
    expect(mockedSecureStore.setItemAsync).toHaveBeenCalledTimes(2);
    expect(mockedSecureStore.setItemAsync.mock.calls[0][0]).toBe(
      'local-secret-vault.index',
    );
    const written = JSON.parse(
      mockedSecureStore.setItemAsync.mock.calls[0][1] as string,
    );
    expect(written[1].pinned).toBe(true);
    expect(written[0].pinned).toBe(false);
  });

  it('updateSecretMetadata rejects unknown ids without writing', async () => {
    mockedSecureStore.getItemAsync.mockResolvedValueOnce(
      JSON.stringify([baseEntry('a')]),
    );
    await expect(
      updateSecretMetadata(baseEntry('zzz') as never),
    ).rejects.toThrow();
    expect(mockedSecureStore.setItemAsync).not.toHaveBeenCalled();
  });
});
