import { act, configure, render, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from 'expo-secure-store';
import React from 'react';
import {
  recoverOrphanedSecrets,
  resetIndexCacheForTests,
  saveSecretEntry,
  scanOrphanedSecrets,
} from '../src/storage/vaultStorage';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

// Suites run in parallel; the default second is too short on a busy machine.
configure({ asyncUtilTimeout: 5000 });

const mockStore = new Map<string, string>();
const mockUpsertAutofillCredentials = jest.fn(async () => undefined);
const mockUpsertNativePasskeys = jest.fn(async () => undefined);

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
const mockSettings = { autofillEnabled: false };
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
    autofillEnabled: mockSettings.autofillEnabled,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
  })),
  saveVaultSettings: jest.fn(async () => undefined),
}));
jest.mock('../modules/vault-autofill', () => ({
  copySensitiveText: async () => false,
  clearSensitiveClipboard: async () => false,
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: async () => undefined,
  upsertAutofillCredentials: (...a: unknown[]) => (mockUpsertAutofillCredentials as (...x: unknown[]) => Promise<void>)(...a),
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
  upsertNativePasskeys: (...a: unknown[]) => (mockUpsertNativePasskeys as (...x: unknown[]) => Promise<void>)(...a),
  removeNativePasskey: async () => undefined,
  deriveKeyPbkdf2Native: async () => null,
}));

const INDEX = 'local-secret-vault.index';
const PREVIOUS = 'local-secret-vault.index.previous';
const PREVIOUS_SAVED = 'local-secret-vault.index.previous.saved';
const CORRUPT = 'local-secret-vault.index.corrupt';
const CORRUPT_OLDER = 'local-secret-vault.index.corrupt.older';

const baseSummary = (id: string, label: string, extra: Record<string, unknown> = {}) => ({
  id,
  label,
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

describe('orphan secret scanner and recovery (storage)', () => {
  beforeEach(() => {
    mockStore.clear();
    resetIndexCacheForTests();
    jest.clearAllMocks();
    mockSettings.autofillEnabled = false;
  });

  it('finds valid and regex-extracted orphans across snapshot keys, excludes active/trashed/missing values, and recovers uniquely without overwriting SecureStore', async () => {
    // Active entry 'active1' and trashed entry 'trashed1' in current index.
    await saveSecretEntry({
      ...baseSummary('active1', 'GitHub'),
      secret: 'active-secret',
    });
    await saveSecretEntry({
      ...baseSummary('trashed1', 'OldNote', { deletedAt: '2026-02-01T00:00:00.000Z' }),
      secret: 'trashed-secret',
    });

    // Orphan 1 in index.previous.saved (valid summary, collides in label with 'GitHub').
    mockStore.set(
      PREVIOUS_SAVED,
      JSON.stringify([
        baseSummary('orphan_valid', 'GitHub', { kind: 'login', username: 'u', websites: ['github.com'] }),
        baseSummary('active1', 'GitHub'),
        baseSummary('trashed1', 'OldNote'),
        baseSummary('no_value', 'Gone'),
      ]),
    );
    mockStore.set('local-secret-vault.secret.orphan_valid', 'recovered-login-pw');

    // Orphan 2 in partially corrupt JSON (only regex can extract its id) with TOTP + secret field.
    mockStore.set(
      CORRUPT,
      '[{"id":"orphan_regex_123456","label":"Partial',
    );
    mockStore.set('local-secret-vault.secret.orphan_regex_123456', 'partial-secret-val');
    mockStore.set('local-secret-vault.totp.orphan_regex_123456', 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP');

    // Orphan 3 in corrupt.older with only secret fields (no primary secret).
    mockStore.set(CORRUPT_OLDER, '{"broken":true,"id":"orphan_fields_99"}');
    mockStore.set(
      'local-secret-vault.fields.orphan_fields_99',
      JSON.stringify([{ key: 'cvv', label: 'CVV', value: '999' }]),
    );

    const getItem = SecureStore.getItemAsync as jest.Mock;
    getItem.mockClear();
    expect(await scanOrphanedSecrets()).toBe(3);
    // Existence-only: fields are never re-read to be parsed by the scan.
    expect(
      getItem.mock.calls.filter(([key]) => key === 'local-secret-vault.fields.orphan_fields_99'),
    ).toHaveLength(1);

    const recovered = await recoverOrphanedSecrets();
    expect(recovered).toHaveLength(3);
    expect(recovered.find((r) => r.id === 'orphan_valid')).toMatchObject({
      kind: 'login',
      username: 'u',
    });
    expect(recovered.find((r) => r.id === 'orphan_regex_123456')).toMatchObject({
      label: 'Recovered secret (orphan_r)',
      kind: 'secret',
      hasTotp: true,
    });
    expect(recovered.find((r) => r.id === 'orphan_fields_99')).toMatchObject({
      kind: 'secret',
      secretFieldKeys: ['cvv'],
    });
    expect(recovered.find((r) => r.id === 'orphan_valid')?.label).toBe('GitHub (recovered)');
    // Existing SecureStore secret values were never overwritten.
    expect(mockStore.get('local-secret-vault.secret.orphan_valid')).toBe('recovered-login-pw');
    expect(mockStore.get('local-secret-vault.secret.orphan_regex_123456')).toBe('partial-secret-val');

    // Second scan finds nothing left to recover.
    expect(await scanOrphanedSecrets()).toBe(0);
  });

  it('does not scan (or read any value) without a repair snapshot', async () => {
    await saveSecretEntry({ ...baseSummary('active1', 'GitHub'), secret: 'active-secret' });
    // Only the routine last-good copy lists an id the index doesn't, and its value exists.
    mockStore.set(PREVIOUS, JSON.stringify([baseSummary('gone', 'Gone')]));
    mockStore.set('local-secret-vault.secret.gone', 'leftover');
    const getItem = SecureStore.getItemAsync as jest.Mock;
    getItem.mockClear();

    expect(await scanOrphanedSecrets()).toBe(0);
    const keys = getItem.mock.calls.map(([key]) => key as string);
    expect(keys.some((key) => key.startsWith('local-secret-vault.secret.'))).toBe(false);
    expect(keys).not.toContain(PREVIOUS);
  });

  it('VaultProvider exposes scanOrphanedSecrets and recoverOrphanedSecrets gated by strong auth and syncs autofill', async () => {
    mockSettings.autofillEnabled = true;
    (LocalAuthentication.hasHardwareAsync as jest.Mock).mockResolvedValue(true);
    (LocalAuthentication.getEnrolledLevelAsync as jest.Mock).mockResolvedValue(
      LocalAuthentication.SecurityLevel.SECRET,
    );

    mockStore.set(INDEX, JSON.stringify([]));
    // As left by an "empty the index" repair.
    mockStore.set(
      PREVIOUS_SAVED,
      JSON.stringify([
        baseSummary('orphan_login', 'Recovered Site', {
          kind: 'login',
          username: 'ada@example.com',
          websites: ['example.com'],
        }),
      ]),
    );
    mockStore.set('local-secret-vault.secret.orphan_login', 'pw-orphan');

    let vault!: ReturnType<typeof useVault>;
    function Harness() {
      vault = useVault();
      return null;
    }
    render(
      React.createElement(VaultProvider, null, React.createElement(Harness)),
    );
    await waitFor(() => expect(vault?.isLoading).toBe(false));
    await waitFor(() => expect(vault.sessionLocked).toBe(false));
    (LocalAuthentication.authenticateAsync as jest.Mock).mockClear();

    let count = 0;
    await act(async () => {
      count = await vault.scanOrphanedSecrets();
    });
    expect(count).toBe(1);
    expect(LocalAuthentication.authenticateAsync).not.toHaveBeenCalled();

    // Cancelled auth aborts recovery.
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({
      success: false,
      error: 'user_cancel',
    });
    let recoveredCount = -1;
    await act(async () => {
      recoveredCount = await vault.recoverOrphanedSecrets();
    });
    expect(recoveredCount).toBe(0);
    expect(vault.entries).toHaveLength(0);

    // Approved auth recovers and syncs to autofill.
    (LocalAuthentication.authenticateAsync as jest.Mock).mockResolvedValueOnce({
      success: true,
    });
    await act(async () => {
      recoveredCount = await vault.recoverOrphanedSecrets();
    });
    expect(recoveredCount).toBe(1);
    expect(vault.entries.map((e) => e.id)).toEqual(['orphan_login']);
    expect(mockUpsertAutofillCredentials).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 'orphan_login',
        username: 'ada@example.com',
        password: 'pw-orphan',
        websites: ['example.com'],
      }),
    ]);
  });
});
