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
  upsertAutofillCredentials: (...a: unknown[]) => mockUpsert(...a),
  removeAutofillCredential: async () => undefined,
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
});

const CSV =
  'name,url,username,password,note\nGitHub,https://github.com,me@x.com,pw-one,hello\nGitHub,https://gitlab.com,me@x.com,pw-two,\n';

describe('VaultProvider import from other apps', () => {
  it('previews, then commits in one batch and mirrors logins to autofill', async () => {
    await mount();
    mockFiles.set('file:///picked/export.csv', CSV);
    let preview: Awaited<ReturnType<Vault['previewImport']>> = null;
    await act(async () => {
      preview = await vault.previewImport('file:///picked/export.csv');
    });
    expect(preview).toMatchObject({ source: 'google', logins: 2, importable: 2, duplicates: 0 });
    expect(vault.entries).toHaveLength(0);

    let summary: Awaited<ReturnType<Vault['commitImport']>> = null;
    await act(async () => {
      summary = await vault.commitImport();
    });
    expect(summary).toMatchObject({ imported: 2, logins: 2, renamed: 1 });
    expect(vault.entries.map((e) => e.label).sort()).toEqual(['GitHub', 'GitHub (2)']);
    const gh = vault.entries.find((e) => e.label === 'GitHub')!;
    expect(gh.websites).toEqual(['github.com']);
    expect(mockStore.get(`local-secret-vault.secret.${gh.id}`)).toBe('pw-one');
    expect(JSON.stringify([...mockStore.entries()].filter(([k]) => k.endsWith('index')))).not.toContain('pw-one');
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0][0]).toHaveLength(2);
    // The cache copy is deleted and a second commit does nothing.
    expect(mockFiles.has('file:///picked/export.csv')).toBe(false);
    await act(async () => {
      expect(await vault.commitImport()).toBeNull();
    });
  });

  it('drops a file that finished reading after a discard (lock or cancel)', async () => {
    await mount();
    mockFiles.set('file:///picked/export.csv', CSV);
    let result: Awaited<ReturnType<Vault['previewImport']>> | undefined;
    await act(async () => {
      const pending = vault.previewImport('file:///picked/export.csv');
      void vault.discardImportPreview();
      result = await pending;
    });
    expect(result).toBeNull();
    expect(mockFiles.has('file:///picked/export.csv')).toBe(false);
    await act(async () => {
      expect(await vault.commitImport()).toBeNull();
    });
    expect(vault.entries).toHaveLength(0);
  });

  it('skips duplicates of existing entries on a second import', async () => {
    await mount();
    for (let i = 0; i < 2; i += 1) {
      mockFiles.set('file:///picked/export.csv', CSV);
      await act(async () => {
        await vault.previewImport('file:///picked/export.csv');
      });
      await act(async () => {
        await vault.commitImport();
      });
    }
    expect(vault.entries).toHaveLength(2);
  });

  it('reports encrypted Bitwarden files and asks for a source when unrecognised', async () => {
    await mount();
    mockFiles.set('file:///a.json', '{"encrypted":true,"data":"x"}');
    await act(async () => {
      expect(await vault.previewImport('file:///a.json')).toBeNull();
    });
    expect(vault.statusMessage?.text).toMatch(/encrypted/i);

    mockFiles.set('file:///b.csv', 'foo,password\nA,pw\n');
    let preview: Awaited<ReturnType<Vault['previewImport']>> = null;
    await act(async () => {
      preview = await vault.previewImport('file:///b.csv');
    });
    expect(preview).toMatchObject({ source: null });
    await act(async () => {
      preview = await vault.previewImport('file:///b.csv', 'generic');
    });
    expect(preview).toMatchObject({ source: 'generic', importable: 1 });
    await act(async () => {
      await vault.discardImportPreview();
    });
    expect(mockFiles.has('file:///b.csv')).toBe(false);
  });
});
