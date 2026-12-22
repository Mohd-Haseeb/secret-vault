import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, configure, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';
import { parseBackupPayload } from '../src/backup';
import { passkeyToEntry, planPasskeySync } from '../src/vault/passkeys';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockStore = new Map<string, string>();
const mockFiles = new Map<string, string>();
const mockCalls: string[] = [];
const mockGetUnsynced = jest.fn();
const mockMarkSynced = jest.fn();
const mockUpsertPasskeys = jest.fn();
const mockRemovePasskey = jest.fn();
const mockClear = jest.fn();
const mockCopySensitive = jest.fn();
const mockConsumeUsage = jest.fn();
const mockSettings = { autofillEnabled: true };

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));
const mockSetString = jest.fn(async () => true);
jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(),
  setStringAsync: (...a: unknown[]) => mockSetString(...(a as [])),
}));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  authenticateAsync: jest.fn(async () => ({ success: true })),
  getEnrolledLevelAsync: jest.fn(async () => 0),
  hasHardwareAsync: jest.fn(async () => false),
}));
jest.mock('../src/storage/settingsStorage', () => {
  const base = {
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
  };
  return {
    defaultVaultSettings: { ...base, autofillEnabled: false },
    loadVaultSettings: jest.fn(async () => ({ ...base, autofillEnabled: mockSettings.autofillEnabled })),
    saveVaultSettings: jest.fn(async () => undefined),
  };
});
jest.mock('../src/backup/backupFile', () => ({
  writeBackupFile: async (name: string, text: string) => {
    mockFiles.set(`file:///cache/${name}`, text);
    return `file:///cache/${name}`;
  },
  readBackupFile: async (uri: string) => mockFiles.get(uri) as string,
  deleteBackupFile: async (uri: string) => {
    mockFiles.delete(uri);
  },
}));
jest.mock('../src/utils/wifiShare', () => ({
  writeWifiQrImage: jest.fn(),
  clearWifiQrImages: jest.fn(async () => undefined),
}));
jest.mock('../modules/vault-autofill', () => ({
  addWifiNetwork: async () => 'saved',
  copySensitiveText: (...a: unknown[]) => mockCopySensitive(...a),
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: async () => undefined,
  upsertAutofillCredentials: async () => undefined,
  removeAutofillCredential: async () => undefined,
  clearAutofillCredentials: async () => {
    mockCalls.push('clear');
    return mockClear();
  },
  isAutofillSupported: () => true,
  isAutofillServiceSelected: async () => false,
  openAutofillSettings: async () => true,
  openAutofillServicePicker: async () => true,
  disableAutofillService: async () => true,
  getBrowserAutofillModes: async () => [],
  openBrowserAutofillSettings: async () => true,
  getPendingSaves: async () => [],
  listPendingSaves: async () => [],
  getPendingSavePassword: async () => null,
  discardPendingSave: async () => undefined,
  consumeAutofillUsageEvents: (...a: unknown[]) => mockConsumeUsage(...a),
  setAutofillOptions: async () => undefined,
  consumeVerifiedAppEvents: async () => [],
  getUnsyncedPasskeys: (...a: unknown[]) => mockGetUnsynced(...a),
  markPasskeysSynced: async (ids: string[]) => {
    mockCalls.push('mark');
    return mockMarkSynced(ids);
  },
  upsertNativePasskeys: (...a: unknown[]) => mockUpsertPasskeys(...a),
  removeNativePasskey: (...a: unknown[]) => mockRemovePasskey(...a),
  deriveKeyPbkdf2Native: async (password: string, salt: string, iterations: number) =>
    require('crypto')
      .pbkdf2Sync(password, Buffer.from(salt, 'base64'), iterations, 32, 'sha256')
      .toString('base64'),
}));

type Vault = ReturnType<typeof useVault>;
let vault: Vault;
function Harness() {
  vault = useVault();
  return null;
}
async function mount() {
  render(
    <VaultProvider>
      <Harness />
    </VaultProvider>,
  );
  await waitFor(() => expect(vault?.isLoading).toBe(false));
  // Let the on-load sync settle.
  await act(async () => {
    await Promise.resolve();
  });
}

const PRIVATE_KEY = 'MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQg-private-key-bytes';
const pk = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  rpId: 'example.com',
  rpName: 'Example',
  userName: 'ada',
  userHandle: 'dXNlcg',
  credentialId: `cred-${id}`,
  privateKey: `${PRIVATE_KEY}-${id}`,
  createdAt: Date.parse('2026-12-01T10:00:00Z'),
  origin: 'https://example.com',
  ...overrides,
});

beforeEach(async () => {
  await AsyncStorage.clear();
  mockStore.clear();
  mockFiles.clear();
  mockCalls.length = 0;
  resetIndexCacheForTests();
  jest.clearAllMocks();
  mockSettings.autofillEnabled = true;
  mockGetUnsynced.mockResolvedValue([]);
  mockMarkSynced.mockResolvedValue(true);
  mockUpsertPasskeys.mockResolvedValue(undefined);
  mockRemovePasskey.mockResolvedValue(undefined);
  mockClear.mockResolvedValue(undefined);
  mockConsumeUsage.mockResolvedValue([]);
});

describe('passkey sync planning', () => {
  it('dedupes by native id and credential id, and still reports every id', () => {
    const existing = [passkeyToEntry(pk('a') as never, new Set())];
    const plan = planPasskeySync(existing, [
      pk('a') as never,
      pk('b', { credentialId: 'cred-a' }) as never,
      pk('c') as never,
      pk('c') as never,
    ]);
    expect(plan.toCreate.map((p) => p.id)).toEqual(['c']);
    expect(plan.allIds).toEqual(['a', 'b', 'c', 'c']);
  });
});

describe('native to vault sync', () => {
  it('saves new passkeys in one batch, then marks them synced; no duplicates on repeat', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a'), pk('b', { credentialId: 'cred-a' }), pk('c')]);
    await mount();
    await waitFor(() => expect(vault.entries.filter((e) => e.kind === 'passkey')).toHaveLength(2));
    expect(mockMarkSynced).toHaveBeenCalledWith(['a', 'b', 'c']);
    const entry = vault.entries.find((e) => e.fields?.some((f) => f.value === 'cred-c'))!;
    expect(mockStore.get(`local-secret-vault.secret.${entry.id}`)).toBe(`${PRIVATE_KEY}-c`);
    // Metadata never carries the private key.
    expect(JSON.stringify(vault.entries)).not.toContain('private-key-bytes');

    await act(async () => {
      await vault.setAutofillEnabled(true).catch(() => undefined);
    });
    expect(vault.entries.filter((e) => e.kind === 'passkey')).toHaveLength(2);
  });

  it('maps usage events (native passkey id) to lastAutofilledAt', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    mockConsumeUsage.mockResolvedValue([{ id: 'a', at: Date.parse('2026-12-02T00:00:00Z') }]);
    await mount();
    await waitFor(() =>
      expect(vault.entries[0]?.lastAutofilledAt).toBe('2026-12-02T00:00:00.000Z'),
    );
  });
});

describe('turning autofill off', () => {
  it('aborts and stays on when passkeys could not be synced, before clear()', async () => {
    await mount();
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    mockMarkSynced.mockResolvedValue(false);
    let stillOn = false;
    await act(async () => {
      stillOn = await vault.setAutofillEnabled(false);
    });
    expect(stillOn).toBe(true);
    expect(mockClear).not.toHaveBeenCalled();
    expect(vault.settings.autofillEnabled).toBe(true);
    expect(vault.statusMessage?.tone).toBe('error');
  });

  it('syncs first and clears afterwards when everything is stored', async () => {
    await mount();
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    mockCalls.length = 0;
    let stillOn = true;
    await act(async () => {
      stillOn = await vault.setAutofillEnabled(false);
    });
    expect(stillOn).toBe(false);
    expect(mockCalls.indexOf('mark')).toBeGreaterThanOrEqual(0);
    expect(mockCalls.indexOf('mark')).toBeLessThan(mockCalls.indexOf('clear'));
    expect(vault.entries.some((e) => e.kind === 'passkey')).toBe(true);
  });

  it('does not wipe the native store on load when the sync fails', async () => {
    mockSettings.autofillEnabled = false;
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    mockMarkSynced.mockResolvedValue(false);
    await mount();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mockClear).not.toHaveBeenCalled();
  });
});

describe('private key stays private', () => {
  it('is never revealed, copied, put in history or health-checked, and survives edits', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    await mount();
    await waitFor(() => expect(vault.entries).toHaveLength(1));
    const entry = vault.entries[0];

    await act(async () => {
      expect(await vault.revealSecret(entry.id)).toBeNull();
      expect(await vault.revealSecretBundle(entry.id)).toBeNull();
      expect(await vault.copySecret(entry.id)).toBe(false);
      expect(await vault.loadPasswordHistory(entry.id)).toBeNull();
      expect(await vault.copySecretField(entry.id, 'x')).toBe(false);
    });
    expect(mockCopySensitive).not.toHaveBeenCalled();
    expect(mockSetString).not.toHaveBeenCalled();

    let report: Awaited<ReturnType<Vault['analyzePasswordHealth']>> = null;
    await act(async () => {
      report = await vault.analyzePasswordHealth();
    });
    expect(report!.checkedCount).toBe(0);

    let draft: Awaited<ReturnType<Vault['loadDraftForEditing']>> = null;
    await act(async () => {
      draft = await vault.loadDraftForEditing(entry);
    });
    expect(draft!.secret).toBe('');
    expect(JSON.stringify(draft)).not.toContain('private-key-bytes');

    await act(async () => {
      expect(await vault.saveDraft({ ...draft!, label: 'Renamed', notes: 'n', tags: 'a' })).toBe(true);
    });
    expect(vault.entries[0].label).toBe('Renamed');
    expect(mockStore.get(`local-secret-vault.secret.${entry.id}`)).toBe(`${PRIVATE_KEY}-a`);
    expect(vault.entries[0].fields).toEqual(entry.fields);
    // History key is never written for a passkey.
    expect([...mockStore.keys()].some((k) => k.includes('.history.'))).toBe(false);
  });

  it('cannot be created through the editor', async () => {
    await mount();
    const { createEmptyDraft } = require('../src/vault/vaultHelpers');
    let ok = true;
    await act(async () => {
      ok = await vault.saveDraft({ ...createEmptyDraft('passkey'), label: 'X', secret: 'k' });
    });
    expect(ok).toBe(false);
  });
});

describe('delete and backup', () => {
  it('removes the native passkey on delete and re-adds it on undo', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    await mount();
    await waitFor(() => expect(vault.entries).toHaveLength(1));
    const id = vault.entries[0].id;
    await act(async () => {
      await vault.deleteSecret(id);
    });
    expect(mockRemovePasskey).toHaveBeenCalledWith('a');
    await act(async () => {
      await vault.undoDelete();
    });
    expect(mockUpsertPasskeys).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'a', privateKey: `${PRIVATE_KEY}-a`, credentialId: 'cred-a' }),
    ]);
  });

  it('does not resurrect a deleted passkey when native removal failed, and retries the removal', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    await mount();
    await waitFor(() => expect(vault.entries).toHaveLength(1));
    mockRemovePasskey.mockRejectedValue(new Error('boom'));
    await act(async () => {
      await vault.deleteSecret(vault.entries[0].id);
    });
    expect(vault.entries).toHaveLength(0);
    // The native copy is still reported as unsynced.
    mockMarkSynced.mockClear();
    await act(async () => {
      await vault.retryLoad();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(vault.entries).toHaveLength(0);
    expect(mockMarkSynced).toHaveBeenCalledWith(['a']);
    expect(mockRemovePasskey.mock.calls.length).toBeGreaterThan(1);
    // Native removal works again: the tombstone is dropped and the entry stays gone.
    mockRemovePasskey.mockResolvedValue(undefined);
    mockGetUnsynced.mockResolvedValue([]); // the native copy is gone now
    await act(async () => {
      await vault.retryLoad();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(await AsyncStorage.getItem('local-secret-vault.passkeyTombstones')).toBeNull();
    expect(vault.entries).toHaveLength(0);
  });

  it('undo of a passkey delete clears its tombstone', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    await mount();
    await waitFor(() => expect(vault.entries).toHaveLength(1));
    mockRemovePasskey.mockRejectedValue(new Error('boom'));
    await act(async () => {
      await vault.deleteSecret(vault.entries[0].id);
    });
    expect(await AsyncStorage.getItem('local-secret-vault.passkeyTombstones')).toContain('"a"');
    await act(async () => {
      await vault.undoDelete();
    });
    expect(await AsyncStorage.getItem('local-secret-vault.passkeyTombstones')).toBeNull();
    expect(vault.entries).toHaveLength(1);
  });

  it('round-trips a passkey entry through an encrypted backup', async () => {
    mockGetUnsynced.mockResolvedValue([pk('a')]);
    await mount();
    await waitFor(() => expect(vault.entries).toHaveLength(1));
    const before = vault.entries[0];

    let uri: string | null = null;
    await act(async () => {
      uri = await vault.exportBackup('correct horse battery');
    });
    expect(uri).not.toBeNull();
    // The file is encrypted: no key material in clear.
    expect(mockFiles.get(uri!)).not.toContain('private-key-bytes');

    await act(async () => {
      await vault.deleteSecret(before.id);
    });
    expect(vault.entries).toHaveLength(0);
    mockUpsertPasskeys.mockClear();

    let result: Awaited<ReturnType<Vault['importBackup']>> = null;
    await act(async () => {
      result = await vault.importBackup(uri!, 'correct horse battery');
    });
    expect(result!.imported).toBe(1);
    const restored = vault.entries[0];
    expect(restored.kind).toBe('passkey');
    expect(restored.fields).toEqual(before.fields);
    expect(mockStore.get(`local-secret-vault.secret.${restored.id}`)).toBe(`${PRIVATE_KEY}-a`);
    expect(mockUpsertPasskeys).toHaveBeenCalledWith([
      expect.objectContaining({ id: 'a', privateKey: `${PRIVATE_KEY}-a` }),
    ]);
  });

  it('refuses a backup whose passkey entry is incomplete', () => {
    const entry = (fields: { key: string; label: string; value: string }[], secret: string) =>
      JSON.stringify({
        entries: [
          {
            summary: {
              id: 'passkey_x',
              label: 'P',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              kind: 'passkey',
              fields,
            },
            secret,
          },
        ],
      });
    const good = [
      { key: 'rpId', label: 'r', value: 'example.com' },
      { key: 'credentialId', label: 'c', value: 'abc' },
      { key: 'userHandle', label: 'u', value: 'dXNlcg' },
    ];
    expect(parseBackupPayload(entry(good, 'key'))).not.toBeNull();
    expect(parseBackupPayload(entry(good, ''))).toBeNull();
    expect(parseBackupPayload(entry(good.slice(1), 'key'))).toBeNull();
  });
});
