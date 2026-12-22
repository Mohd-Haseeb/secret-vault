jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

import { act, configure, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { parseImportText, prepareImport } from '../src/import';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';
import { createEmptyDraft, createSecretEntry } from '../src/vault/vaultHelpers';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockStore = new Map<string, string>();
const mockFiles = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));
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
    autofillEnabled: false,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
  },
  loadVaultSettings: jest.fn(async () => ({
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: false,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
  })),
  saveVaultSettings: jest.fn(async () => undefined),
}));
jest.mock('../src/backup/backupFile', () => ({
  writeBackupFile: async (name: string, text: string) => {
    mockFiles.set(name, text);
    return name;
  },
  readBackupFile: async (uri: string) => {
    const v = mockFiles.get(uri);
    if (v === undefined) throw new Error('missing');
    return v;
  },
  deleteBackupFile: async (uri: string) => {
    mockFiles.delete(uri);
  },
}));
jest.mock('../modules/vault-autofill', () => ({
  copySensitiveText: async () => false,
  clearSensitiveClipboard: async () => false,
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: async () => undefined,
  upsertAutofillCredentials: async () => undefined,
  removeAutofillCredential: async () => undefined,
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
  getUnsyncedPasskeys: async () => [],
  markPasskeysSynced: async () => true,
  upsertNativePasskeys: async () => undefined,
  removeNativePasskey: async () => undefined,
  deriveKeyPbkdf2Native: async () => null,
}));

describe('custom fields and sshKey / bank import', () => {
  beforeEach(() => {
    mockStore.clear();
    mockFiles.clear();
    resetIndexCacheForTests();
    jest.clearAllMocks();
  });

  it('cleanFields trims labels and defaults blank custom field labels to Field', () => {
    const draft = createEmptyDraft('login');
    draft.label = 'Custom';
    draft.secret = 'pw';
    draft.fields = [{ key: '  custom_1 ', label: '   ', value: '  visible-val  ' }];
    draft.secretFields = [{ key: '  sec_1 ', label: '  PIN  ', value: '  9999  ' }];
    const entry = createSecretEntry(draft);
    expect(entry.fields).toEqual([{ key: 'custom_1', label: 'Field', value: 'visible-val' }]);
    expect(entry.secretFieldKeys).toEqual(['sec_1']);
    expect(entry.secretFields).toEqual([{ key: 'sec_1', label: 'PIN', value: '9999' }]);
  });

  it('preserves Bitwarden JSON hidden custom fields as secretFields and imports type 5 SSH keys', () => {
    const json = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: 'Work Login',
          notes: 'base note',
          login: { username: 'me', password: 'pw', uris: [{ uri: 'https://work.example' }] },
          fields: [
            { name: 'Team', value: 'Platform', type: 0 },
            { name: 'Recovery PIN', value: '8421', type: 1 },
          ],
        },
        {
          type: 5,
          name: 'Prod Bastion',
          notes: 'ssh note',
          sshKey: {
            privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----',
            publicKey: 'ssh-ed25519 AAAA...',
            keyFingerprint: 'SHA256:xyz',
            passphrase: 'pass',
          },
          fields: [{ name: 'Secret Token', value: 'tok-99', type: 1 }],
        },
      ],
    });

    const parsed = parseImportText(json);
    expect(parsed.droppedFields).toBe(0);
    expect(parsed.items.map((i) => i.kind)).toEqual(['login', 'sshKey']);

    const { plan, preview } = prepareImport(json, []);
    expect(preview.importable).toBe(2);
    expect(preview.sshKeys).toBe(1);

    const [loginPlan, sshPlan] = plan.toSave;
    expect(loginPlan.draft.fields).toContainEqual(
      expect.objectContaining({ label: 'Team', value: 'Platform' }),
    );
    expect(loginPlan.draft.secretFields).toContainEqual(
      expect.objectContaining({ label: 'Recovery PIN', value: '8421' }),
    );
    expect(loginPlan.draft.notes).not.toContain('8421');

    expect(sshPlan.draft.kind).toBe('sshKey');
    expect(sshPlan.draft.fields).toContainEqual(
      expect.objectContaining({ key: 'publicKey', value: 'ssh-ed25519 AAAA...' }),
    );
    expect(sshPlan.draft.fields).toContainEqual(
      expect.objectContaining({ key: 'fingerprint', value: 'SHA256:xyz' }),
    );
    expect(sshPlan.draft.secretFields).toContainEqual(
      expect.objectContaining({ key: 'passphrase', value: 'pass' }),
    );
    expect(sshPlan.draft.secretFields).toContainEqual(
      expect.objectContaining({ label: 'Secret Token', value: 'tok-99' }),
    );
  });

  it('imports CSV ssh and bank types when secret is present and skips empty ssh rows', () => {
    const csv = [
      'type,name,url,username,password,notes',
      'ssh,Deploy Key,,git,PRIVKEY,prod',
      'ssh,Empty SSH,,git,,no key',
      'bank,Checking,https://bank.example,,DE89370400440532013000,main',
    ].join('\n');
    const parsed = parseImportText(csv, 'generic');
    expect(parsed.items.map((i) => i.kind)).toEqual(['sshKey', 'bank']);
    expect(parsed.skipped.empty).toBe(1);
    const { preview } = prepareImport(csv, []);
    expect(preview).toMatchObject({ sshKeys: 1, banks: 1, importable: 2 });
  });

  it('commits Bitwarden hidden custom fields into encrypted SecureStore only (not index)', async () => {
    let vault!: ReturnType<typeof useVault>;
    function Harness() {
      vault = useVault();
      return null;
    }
    render(
      React.createElement(VaultProvider, null, React.createElement(Harness)),
    );
    await waitFor(() => expect(vault?.isLoading).toBe(false));

    const json = JSON.stringify({
      encrypted: false,
      items: [
        {
          type: 1,
          name: 'Portal',
          login: { username: 'u', password: 'pw', uris: [{ uri: 'https://portal.test' }] },
          fields: [
            { name: 'Dept', value: 'Ops', type: 0 },
            { name: 'API Secret', value: 'hidden-val-99', type: 1 },
          ],
        },
      ],
    });
    mockFiles.set('file:///bw.json', json);

    await act(async () => {
      await vault.previewImport('file:///bw.json');
    });
    await act(async () => {
      await vault.commitImport();
    });

    expect(vault.entries).toHaveLength(1);
    const saved = vault.entries[0];
    expect(saved.fields).toContainEqual(expect.objectContaining({ label: 'Dept', value: 'Ops' }));
    expect(saved.secretFieldKeys).toHaveLength(1);
    expect(mockStore.get('local-secret-vault.index')).not.toContain('hidden-val-99');
    expect(mockStore.get(`local-secret-vault.fields.${saved.id}`)).toContain('hidden-val-99');
  });
});
