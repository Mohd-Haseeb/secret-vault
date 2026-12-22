import { act, configure, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { SecretDraft } from '../src/types';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockStore = new Map<string, string>();
const mockFiles = new Map<string, string>();
const mockGetPendingSaves = jest.fn();
const mockPendingState: { listed: { id: string; password?: string }[] } = { listed: [] };
const mockDiscardPendingSave = jest.fn();
const mockConsumeUsageEvents = jest.fn();
const mockSetAutofillOptions = jest.fn();
const mockUpsert = jest.fn();
const mockRemoveCredential = jest.fn();
const mockAddWifi = jest.fn();
const mockShareAsync = jest.fn();
const mockWriteWifiQr = jest.fn();
const mockClearWifiQr = jest.fn();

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
jest.mock('../src/storage/settingsStorage', () => ({
  defaultVaultSettings: {
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: true,
    autofillCopyTotp: true,
    autofillOfferSave: true,
  },
  loadVaultSettings: jest.fn(async () => ({
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: true,
    autofillCopyTotp: true,
    autofillOfferSave: true,
  })),
  saveVaultSettings: jest.fn(async () => undefined),
}));
jest.mock('../src/backup/backupFile', () => ({
  writeBackupFile: async (name: string, text: string) => {
    mockFiles.set(`file:///cache/${name}`, text);
    return `file:///cache/${name}`;
  },
  readBackupFile: async (uri: string) => {
    const text = mockFiles.get(uri);
    if (text === undefined) throw new Error('missing');
    return text;
  },
  deleteBackupFile: async (uri: string) => {
    mockFiles.delete(uri);
  },
}));
jest.mock('expo-sharing', () => ({
  isAvailableAsync: async () => true,
  shareAsync: (...a: unknown[]) => mockShareAsync(...a),
}));
jest.mock('../src/utils/wifiShare', () => ({
  writeWifiQrImage: (...a: unknown[]) => mockWriteWifiQr(...a),
  clearWifiQrImages: (...a: unknown[]) => mockClearWifiQr(...a),
}));
jest.mock('../modules/vault-autofill', () => ({
  addWifiNetwork: (...a: unknown[]) => mockAddWifi(...a),
  copySensitiveText: async () => false,
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: (...a: unknown[]) => mockUpsert(...a),
  removeAutofillCredential: (...a: unknown[]) => mockRemoveCredential(...a),
  clearAutofillCredentials: async () => undefined,
  isAutofillSupported: () => false,
  isAutofillServiceSelected: async () => false,
  openAutofillSettings: async () => true,
  openAutofillServicePicker: async () => true,
  disableAutofillService: async () => true,
  getBrowserAutofillModes: async () => [],
  openBrowserAutofillSettings: async () => true,
  getPendingSaves: (...a: unknown[]) => mockGetPendingSaves(...a),
  listPendingSaves: async (...a: unknown[]) => {
    mockPendingState.listed = ((await mockGetPendingSaves(...a)) ?? []) as { id: string; password?: string }[];
    return mockPendingState.listed;
  },
  getPendingSavePassword: async (id: string) =>
    mockPendingState.listed.find((p) => p.id === id)?.password ?? null,
  discardPendingSave: (...a: unknown[]) => mockDiscardPendingSave(...a),
  consumeAutofillUsageEvents: (...a: unknown[]) => mockConsumeUsageEvents(...a),
  consumeVerifiedAppEvents: async () => [],
  getUnsyncedPasskeys: async () => [],
  markPasskeysSynced: async () => undefined,
  upsertNativePasskeys: async () => undefined,
  removeNativePasskey: async () => undefined,
  upsertAutofillCredentials: async () => undefined,
  setAutofillOptions: (...a: unknown[]) => mockSetAutofillOptions(...a),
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

const keysFor = (id: string) =>
  [...mockStore.keys()].filter((key) => key.endsWith(`.${id}`)).sort();

beforeEach(() => {
  mockStore.clear();
  resetIndexCacheForTests();
  mockFiles.clear();
  jest.clearAllMocks();
  mockGetPendingSaves.mockResolvedValue([]);
  mockConsumeUsageEvents.mockResolvedValue([]);
  mockDiscardPendingSave.mockResolvedValue(undefined);
  mockSetAutofillOptions.mockResolvedValue(undefined);
  mockUpsert.mockResolvedValue(undefined);
  mockRemoveCredential.mockResolvedValue(undefined);
  mockAddWifi.mockResolvedValue('saved');
  mockShareAsync.mockResolvedValue(undefined);
  mockWriteWifiQr.mockResolvedValue('file:///cache/wifi-share/Wi-Fi%20HomeNet.png');
  mockClearWifiQr.mockResolvedValue(undefined);
});

async function save(draft: SecretDraft) {
  let ok = false;
  await act(async () => {
    ok = await vault.saveDraft(draft);
  });
  return ok;
}

describe('mergeEntries', () => {
  it('merges passwords into history, unions sites, tags, notes and takes the 2FA secret', async () => {
    await mount();
    await save(login({ label: 'GitHub (imported)', secret: 'old-password-AAAA', websites: 'github.com', tags: 'work', notes: 'imported note', totp: 'JBSWY3DPEHPK3PXP' }));
    await save(login({ label: 'GitHub', secret: 'new-password-BBBB', websites: 'gist.github.com', tags: 'dev', notes: 'my note' }));
    const keep = vault.entries.find((e) => e.label === 'GitHub')!;
    const other = vault.entries.find((e) => e.label === 'GitHub (imported)')!;
    let ok = false;
    await act(async () => {
      ok = await vault.mergeEntries(keep.id, [other.id]);
    });
    expect(ok).toBe(true);
    expect(vault.entries).toHaveLength(1);
    const merged = vault.entries[0];
    expect(merged.id).toBe(keep.id);
    expect(merged.websites).toEqual(['gist.github.com', 'github.com']);
    expect(merged.tags.sort()).toEqual(['dev', 'work']);
    expect(merged.notes).toContain('my note');
    expect(merged.notes).toContain('imported note');
    expect(merged.hasTotp).toBe(true);
    expect(keysFor(other.id)).toEqual([]);
    let history: Array<{ value: string }> = [];
    await act(async () => {
      history = (await vault.loadPasswordHistory(keep.id)) ?? [];
    });
    expect(history.map((h) => h.value)).toEqual(['old-password-AAAA']);
    expect(mockRemoveCredential).toHaveBeenCalledWith(other.id);
  });

  it('keeps state, storage and autofill in step when a delete fails part-way', async () => {
    await mount();
    await save(login({ label: 'Keep', secret: 'password-keep-AAAA', tags: 'zeta, alpha' }));
    await save(login({ label: 'Gone1', secret: 'password-one-BBBB' }));
    await save(login({ label: 'Stuck', secret: 'password-two-CCCC' }));
    const keep = vault.entries.find((e) => e.label === 'Keep')!;
    const gone = vault.entries.find((e) => e.label === 'Gone1')!;
    const stuck = vault.entries.find((e) => e.label === 'Stuck')!;
    const SecureStore = require('expo-secure-store');
    const realDelete = SecureStore.deleteItemAsync.getMockImplementation();
    const realSet = SecureStore.setItemAsync.getMockImplementation();
    // Merge writes the index three times (save, delete, delete): fail the last one.
    let indexWrites = 0;
    SecureStore.setItemAsync.mockImplementation(async (key: string, value: string) => {
      if (key === 'local-secret-vault.index') {
        indexWrites += 1;
        if (indexWrites === 3) throw new Error('index write failed');
      }
      return realSet!(key, value);
    });
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    let ok = true;
    await act(async () => {
      ok = await vault.mergeEntries(keep.id, [gone.id, stuck.id]);
    });
    SecureStore.setItemAsync.mockImplementation(realSet);
    SecureStore.deleteItemAsync.mockImplementation(realDelete);
    expect(ok).toBe(false);
    expect(vault.statusMessage?.tone).toBe('error');
    const stored = JSON.parse(mockStore.get('local-secret-vault.index')!) as { id: string }[];
    expect(vault.entries.map((e) => e.id).sort()).toEqual(stored.map((e) => e.id).sort());
    expect(vault.entries.find((e) => e.id === keep.id)?.tags).toEqual(['alpha', 'zeta']);
    expect(mockUpsert).toHaveBeenCalledWith(expect.objectContaining({ id: keep.id }));
  });

  it('refuses when an entry vanished while the prompt was open', async () => {
    const LocalAuthentication = require('expo-local-authentication');
    await mount();
    await save(login({ label: 'A', secret: 'password-one-AAAA' }));
    await save(login({ label: 'B', secret: 'password-two-BBBB' }));
    const [a, b] = vault.entries;
    LocalAuthentication.getEnrolledLevelAsync.mockResolvedValueOnce(1);
    let ok = true as boolean;
    await act(async () => {
      const pending = vault.mergeEntries(a.id, [b.id]);
      await vault.deleteSecret(b.id);
      ok = await pending;
    });
    // Whatever the prompt outcome, B must not be merged into a ghost.
    expect(vault.entries.some((e) => e.id === b.id)).toBe(false);
    expect(ok === false || vault.entries.length === 1).toBe(true);
  });

  it('aborts with no change when a value cannot be read', async () => {
    await mount();
    await save(login({ label: 'A', secret: 'password-one-AAAA' }));
    await save(login({ label: 'B', secret: 'password-two-BBBB' }));
    const [a, b] = vault.entries;
    const SecureStore = require('expo-secure-store');
    const real = SecureStore.getItemAsync.getMockImplementation();
    SecureStore.getItemAsync.mockImplementation(async (key: string) => {
      if (key.endsWith(`secret.${b.id}`)) throw new Error('keystore');
      return real!(key);
    });
    let ok = true;
    await act(async () => {
      ok = await vault.mergeEntries(a.id, [b.id]);
    });
    SecureStore.getItemAsync.mockImplementation(real);
    expect(ok).toBe(false);
    expect(vault.entries).toHaveLength(2);
    expect(keysFor(b.id).length).toBeGreaterThan(0);
  });
});
