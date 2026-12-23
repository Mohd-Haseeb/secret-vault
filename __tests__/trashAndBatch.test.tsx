import { act, configure, render, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import * as LocalAuthentication from 'expo-local-authentication';
import React from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import {
  loadSecretSummaries,
  loadVaultIndex,
  purgeExpiredTrash,
  resetIndexCacheForTests,
  saveSecretEntry,
  TRASH_RETENTION_MS,
} from '../src/storage/vaultStorage';
import { SecretDraft } from '../src/types';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockStore = new Map<string, string>();
const mockFiles = new Map<string, string>();
const mockCopySensitiveText = jest.fn(async () => false);
const mockClearSensitiveClipboard = jest.fn(async () => true);
const mockRemoveAutofillCredential = jest.fn(async () => undefined);
const mockUpsertAutofillCredential = jest.fn(async () => undefined);
const mockGetUnsyncedPasskeys = jest.fn(async () => [] as Record<string, unknown>[]);
const mockMarkPasskeysSynced = jest.fn(async () => true);
const mockUpsertNativePasskeys = jest.fn(async () => undefined);
const mockRemoveNativePasskey = jest.fn(async () => undefined);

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
jest.mock('expo-clipboard', () => ({
  getStringAsync: jest.fn(),
  setStringAsync: jest.fn(async () => true),
}));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  authenticateAsync: jest.fn(async () => ({ success: true })),
  getEnrolledLevelAsync: jest.fn(async () => 0),
  hasHardwareAsync: jest.fn(async () => false),
}));
const mockSettings = { autofillEnabled: true, requireAuthOnReveal: false };
jest.mock('../src/storage/settingsStorage', () => ({
  defaultVaultSettings: {
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: true,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
  },
  loadVaultSettings: jest.fn(async () => ({
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: mockSettings.requireAuthOnReveal,
    blockScreenshots: true,
    autofillEnabled: mockSettings.autofillEnabled,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
  })),
  saveVaultSettings: jest.fn(async () => undefined),
}));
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
jest.mock('../modules/vault-autofill', () => ({
  copySensitiveText: (...a: unknown[]) => (mockCopySensitiveText as (...x: unknown[]) => Promise<boolean>)(...a),
  clearSensitiveClipboard: (...a: unknown[]) => (mockClearSensitiveClipboard as (...x: unknown[]) => Promise<boolean>)(...a),
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: (...a: unknown[]) => (mockUpsertAutofillCredential as (...x: unknown[]) => Promise<void>)(...a),
  upsertAutofillCredentials: async () => undefined,
  removeAutofillCredential: (...a: unknown[]) => (mockRemoveAutofillCredential as (...x: unknown[]) => Promise<void>)(...a),
  clearAutofillCredentials: async () => undefined,
  isAutofillSupported: () => false,
  isAutofillServiceSelected: async () => false,
  openAutofillSettings: async () => false,
  openAutofillServicePicker: async () => false,
  disableAutofillService: async () => false,
  getBrowserAutofillModes: async () => [],
  openBrowserAutofillSettings: async () => false,
  getPendingSaves: async () => [],
  listPendingSaves: async () => [],
  getPendingSavePassword: async () => null,
  discardPendingSave: async () => undefined,
  consumeAutofillUsageEvents: async () => [],
  consumeVerifiedAppEvents: async () => [],
  setAutofillOptions: async () => undefined,
  getUnsyncedPasskeys: (...a: unknown[]) => (mockGetUnsyncedPasskeys as (...x: unknown[]) => Promise<Record<string, unknown>[]>)(...a),
  markPasskeysSynced: (...a: unknown[]) => (mockMarkPasskeysSynced as (...x: unknown[]) => Promise<boolean>)(...a),
  upsertNativePasskeys: (...a: unknown[]) => (mockUpsertNativePasskeys as (...x: unknown[]) => Promise<void>)(...a),
  removeNativePasskey: (...a: unknown[]) => (mockRemoveNativePasskey as (...x: unknown[]) => Promise<void>)(...a),
  deriveKeyArgon2idNative: async () => null,
  hasNativeArgon2id: () => false,
  deriveKeyPbkdf2Native: async (password: string, salt: string, iterations: number) =>
    require('crypto')
      .pbkdf2Sync(password, Buffer.from(salt, 'base64'), iterations, 32, 'sha256')
      .toString('base64'),
}));

let vault!: ReturnType<typeof useVault>;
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
}

function login(overrides: Partial<SecretDraft> = {}): SecretDraft {
  return {
    ...createEmptyDraft('login'),
    label: 'GitHub',
    username: 'me@x.com',
    websites: 'github.com',
    secret: 'Tr0ub4dor&3-xylophone!Q',
    ...overrides,
  };
}

describe('Trash, Batch actions, Clipboard wipe on lock, and Passkey replacement', () => {
  beforeEach(() => {
    mockStore.clear();
    mockFiles.clear();
    resetIndexCacheForTests();
    jest.clearAllMocks();
    mockSettings.autofillEnabled = true;
    mockSettings.requireAuthOnReveal = false;
    mockCopySensitiveText.mockResolvedValue(false);
    mockGetUnsyncedPasskeys.mockResolvedValue([]);
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(false);
    (LocalAuthentication.getEnrolledLevelAsync as jest.Mock).mockResolvedValue(0);
  });

  it('splits active and trashed entries in loadVaultIndex and purges entries >= 30 days old', async () => {
    const now = Date.parse('2026-06-15T00:00:00.000Z');
    await saveSecretEntry({
      id: 'active',
      label: 'Active',
      tags: [],
      pinned: false,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      secret: 'pw-active',
    });
    await saveSecretEntry({
      id: 'recent_trash',
      label: 'Recent Trash',
      tags: [],
      pinned: false,
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
      deletedAt: new Date(now - (TRASH_RETENTION_MS - 1000)).toISOString(),
      secret: 'pw-recent',
    });
    await saveSecretEntry({
      id: 'expired_trash',
      label: 'Expired Trash',
      tags: [],
      pinned: false,
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
      deletedAt: new Date(now - TRASH_RETENTION_MS).toISOString(),
      secret: 'pw-expired',
    });

    const loaded = await loadVaultIndex();
    expect(loaded.entries.map((e) => e.id)).toEqual(['active']);
    expect(loaded.trashed.map((e) => e.id)).toEqual(['recent_trash', 'expired_trash']);
    expect((await loadSecretSummaries()).map((e) => e.id)).toEqual(['active']);

    const purged = await purgeExpiredTrash(now);
    expect(purged).toEqual(['expired_trash']);
    expect(mockStore.has('local-secret-vault.secret.expired_trash')).toBe(false);
    expect(mockStore.has('local-secret-vault.secret.recent_trash')).toBe(true);
    expect((await loadVaultIndex()).trashed.map((e) => e.id)).toEqual(['recent_trash']);
  });

  it('supports restoreDeletedSecret (avoiding label collisions), permanentlyDeleteSecret, and emptyTrash with strong auth', async () => {
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
    (LocalAuthentication.getEnrolledLevelAsync as jest.Mock).mockResolvedValue(1);
    await mount();
    await waitFor(() => expect(vault.sessionLocked).toBe(false));
    (LocalAuthentication.authenticateAsync as jest.Mock).mockClear();

    await act(async () => {
      await vault.saveDraft(login({ label: 'GitHub', secret: 'pw-1' }));
      await vault.saveDraft(login({ label: 'GitLab', websites: 'gitlab.com', secret: 'pw-2' }));
    });
    const gh = vault.entries.find((e) => e.label === 'GitHub')!;
    const gl = vault.entries.find((e) => e.label === 'GitLab')!;

    await act(async () => {
      await vault.deleteSecret(gh.id);
    });
    expect(vault.entries.map((e) => e.id)).toEqual([gl.id]);
    expect(vault.trashedEntries.map((e) => e.id)).toEqual([gh.id]);

    // Create a new active entry with the same label while original is in Trash.
    await act(async () => {
      await vault.saveDraft(login({ label: 'GitHub', websites: 'gh.example', secret: 'pw-new' }));
    });
    await act(async () => {
      expect(await vault.restoreDeletedSecret(gh.id)).toBe(true);
    });
    expect(vault.trashedEntries).toEqual([]);
    const restored = vault.entries.find((e) => e.id === gh.id)!;
    expect(restored.label).toBe('GitHub (restored)');
    expect(restored.deletedAt).toBeUndefined();
    expect(mockUpsertAutofillCredential).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: gh.id, password: 'pw-1' }),
    );

    // Move two entries to trash and emptyTrash with strong auth.
    await act(async () => {
      expect(await vault.batchDeleteEntries([gh.id, gl.id])).toBe(2);
    });
    expect(vault.trashedEntries).toHaveLength(2);
    (LocalAuthentication.authenticateAsync as jest.Mock).mockClear();
    await act(async () => {
      expect(await vault.emptyTrash()).toBe(true);
    });
    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledTimes(1);
    expect(vault.trashedEntries).toEqual([]);
    expect(mockStore.has(`local-secret-vault.secret.${gh.id}`)).toBe(false);
    expect(mockStore.has(`local-secret-vault.secret.${gl.id}`)).toBe(false);
  });

  it('batchUpdateEntries updates folder and unions normalized tags in one metadata write', async () => {
    await mount();
    await act(async () => {
      await vault.saveDraft(login({ label: 'A', tags: 'Alpha', collection: 'Old' }));
      await vault.saveDraft(login({ label: 'B', websites: 'b.com', tags: 'beta' }));
    });
    const [b, a] = vault.entries;

    await act(async () => {
      expect(
        await vault.batchUpdateEntries([a.id, b.id], {
          collection: 'Work',
          addTags: ['  Urgent ', 'ALPHA', ''],
        }),
      ).toBe(true);
    });

    const nextA = vault.entries.find((e) => e.id === a.id)!;
    const nextB = vault.entries.find((e) => e.id === b.id)!;
    expect(nextA.collection).toBe('Work');
    expect(nextB.collection).toBe('Work');
    expect(nextA.tags).toEqual(['alpha', 'urgent']);
    expect(nextB.tags).toEqual(['alpha', 'beta', 'urgent']);
  });

  it('importBackup removes re-imported entry from trashedEntries when its id was in Trash and supports v2 argon2id export', async () => {
    const argon2Mod = require('@noble/hashes/argon2.js') as {
      argon2idAsync: (
        pw: Uint8Array,
        salt: Uint8Array,
        opts?: { t?: number; m?: number; p?: number; dkLen?: number },
      ) => Promise<Uint8Array>;
    };
    const realArgon2 = argon2Mod.argon2idAsync;
    const argon2Spy = jest
      .spyOn(argon2Mod, 'argon2idAsync')
      .mockImplementation((pw, salt, opts) =>
        realArgon2(pw, salt, { ...opts, t: 1, m: 1024, p: 1 }),
      );
    try {
      await mount();
      await act(async () => {
        await vault.saveDraft(login({ label: 'Site', secret: 'pw-site' }));
      });
      const entryId = vault.entries[0].id;
      let uri: string | null = null;
      await act(async () => {
        uri = await vault.exportBackup('a long enough password', { kdf: 'argon2id' });
      });
      expect(uri).not.toBeNull();
      const exported = JSON.parse(mockFiles.get(uri!) as string);
      expect(exported.version).toBe(2);
      expect(exported.kdf).toMatchObject({ name: 'Argon2id', t: 3, m: 65536, p: 1 });

      await act(async () => {
        await vault.deleteSecret(entryId);
      });
      expect(vault.entries).toHaveLength(0);
      expect(vault.trashedEntries).toHaveLength(1);

      await act(async () => {
        const res = await vault.importBackup(uri!, 'a long enough password');
        expect(res).toEqual({ imported: 1, skippedExisting: 0, renamed: 0, filesFailed: 0, filesOverLimit: 0 });
      });
      expect(vault.entries.map((e) => e.id)).toEqual([entryId]);
      expect(vault.entries[0].deletedAt).toBeUndefined();
      expect(vault.trashedEntries).toEqual([]);
    } finally {
      argon2Spy.mockRestore();
    }
  });

  it('clears both JS-owned clipboard and native sensitive clipboard on lockNow', async () => {
    await mount();
    // 1. JS clipboard fallback path.
    (Clipboard.setStringAsync as jest.Mock).mockResolvedValue(true);
    (Clipboard.getStringAsync as jest.Mock).mockResolvedValue('secret-js');
    await act(async () => {
      expect(await vault.copyText('secret-js', 'Password')).toBe(true);
    });
    act(() => {
      vault.lockNow();
    });
    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith(''));
    expect(mockClearSensitiveClipboard).not.toHaveBeenCalled();

    // 2. Native sensitive clipboard path after unlock.
    await act(async () => {
      await vault.unlockVault();
    });
    mockCopySensitiveText.mockResolvedValue(true);
    await act(async () => {
      expect(await vault.copyText('secret-native', 'Password')).toBe(true);
    });
    act(() => {
      vault.lockNow();
    });
    await waitFor(() => expect(mockClearSensitiveClipboard).toHaveBeenCalledTimes(1));
  });

  it.each([
    ['ios', 0],
    ['android', 1],
  ] as const)('on %s, leaving the app wipes a native copy %i times', async (os, wipes) => {
    const originalOs = Platform.OS;
    Platform.OS = os;
    const listeners: ((state: AppStateStatus) => void)[] = [];
    const addEventListener = AppState.addEventListener;
    AppState.addEventListener = ((_type: string, listener: (state: AppStateStatus) => void) => {
      listeners.push(listener);
      return { remove: () => undefined };
    }) as never;
    try {
      await mount();
      mockCopySensitiveText.mockResolvedValue(true);
      mockClearSensitiveClipboard.mockClear();
      await act(async () => {
        expect(await vault.copyText('secret-native', 'Password')).toBe(true);
      });
      await act(async () => listeners.forEach((listener) => listener('background')));
      expect(vault.sessionLocked).toBe(true);
      expect(mockClearSensitiveClipboard).toHaveBeenCalledTimes(wipes);
    } finally {
      Platform.OS = originalOs;
      AppState.addEventListener = addEventListener;
    }
  });

  it('moves a superseded vault passkey (same rpId, userHandle, binding) to Recently deleted', async () => {
    const oldPk = {
      id: 'pk-old',
      rpId: 'example.com',
      rpName: 'Example',
      userName: 'ada',
      userHandle: 'dXNlcg',
      credentialId: 'cred-old',
      privateKey: 'priv-old',
      createdAt: 1000,
      origin: 'https://example.com',
    };
    mockGetUnsyncedPasskeys.mockResolvedValueOnce([oldPk]);
    await mount();
    await waitFor(() => expect(vault.entries).toHaveLength(1));
    expect(vault.entries[0].id).toBe('passkey_pk-old');

    const newPk = {
      id: 'pk-new',
      rpId: 'example.com',
      rpName: 'Example',
      userName: 'ada',
      userHandle: 'dXNlcg',
      credentialId: 'cred-new',
      privateKey: 'priv-new',
      createdAt: 2000,
      origin: 'https://example.com',
    };
    // The native copy of the old one can't be removed: its tombstone must stay.
    mockRemoveNativePasskey.mockRejectedValueOnce(new Error('native down'));
    mockGetUnsyncedPasskeys.mockResolvedValueOnce([newPk]);
    await act(async () => {
      await vault.retryLoad();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(vault.entries.filter((e) => e.kind === 'passkey')).toHaveLength(1);
    expect(vault.entries[0].id).toBe('passkey_pk-new');
    expect(vault.entries[0].label).toBe('Example passkey');
    expect(mockStore.get('local-secret-vault.secret.passkey_pk-new')).toBe('priv-new');

    // Not deleted: in Recently deleted, key still stored, tombstoned.
    expect(vault.trashedEntries.map((e) => e.id)).toEqual(['passkey_pk-old']);
    expect(vault.trashedEntries[0].deletedAt).toEqual(expect.any(String));
    expect(mockStore.get('local-secret-vault.secret.passkey_pk-old')).toBe('priv-old');
    const index = await loadVaultIndex();
    expect(index.trashed.map((e) => e.id)).toEqual(['passkey_pk-old']);
    expect(mockRemoveNativePasskey).toHaveBeenCalledWith('pk-old');
    const { loadPasskeyTombstones } = require('../src/storage/passkeyTombstones');
    expect(await loadPasskeyTombstones()).toEqual([{ id: 'pk-old', credentialId: 'cred-old' }]);

    // The native copy shows up again as unsynced: the sync must not revive it.
    mockRemoveNativePasskey.mockRejectedValueOnce(new Error('native down'));
    mockGetUnsyncedPasskeys.mockResolvedValueOnce([oldPk]);
    await act(async () => {
      await vault.retryLoad();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(vault.entries.map((e) => e.id)).toEqual(['passkey_pk-new']);
    expect(vault.trashedEntries.map((e) => e.id)).toEqual(['passkey_pk-old']);
  });
});
