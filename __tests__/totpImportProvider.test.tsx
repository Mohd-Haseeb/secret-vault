import { act, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Platform } from 'react-native';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';
import type { TotpImportItem, TotpParams } from '../src/types';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

const mockStore = new Map<string, string>();
const mockUpsert = jest.fn();
const mockAuth = jest.fn();
/** Keys or values that make secure storage fail, to force partial imports. */
let mockFail: { read?: (key: string) => boolean; write?: (key: string, value: string) => boolean } = {};

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => {
    if (mockFail.read?.(key)) throw new Error('keystore');
    return mockStore.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    if (mockFail.write?.(key, value)) throw new Error('keystore');
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn(), setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  authenticateAsync: (...a: unknown[]) => mockAuth(...a),
  getEnrolledLevelAsync: jest.fn(async () => 1),
  hasHardwareAsync: jest.fn(async () => true),
}));
jest.mock('../src/storage/settingsStorage', () => {
  const settings = {
    lockTimeout: '60s',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: true,
    autofillCopyTotp: true,
    autofillOfferSave: true,
  };
  return {
    defaultVaultSettings: settings,
    loadVaultSettings: jest.fn(async () => settings),
    saveVaultSettings: jest.fn(async () => undefined),
  };
});
jest.mock('../modules/vault-autofill', () => ({
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: (...a: unknown[]) => mockUpsert(...a),
  upsertAutofillCredentials: async () => undefined,
  removeAutofillCredential: async () => undefined,
  clearAutofillCredentials: async () => undefined,
  isAutofillSupported: () => false,
  isAutofillServiceSelected: async () => false,
  getBrowserAutofillModes: async () => [],
  getPendingSaves: async () => [],
  listPendingSaves: async () => [],
  consumeAutofillUsageEvents: async () => [],
  setAutofillOptions: async () => undefined,
}));

type Vault = ReturnType<typeof useVault>;
let vault: Vault;
const Harness = () => {
  vault = useVault();
  return null;
};

async function mount() {
  render(
    <VaultProvider>
      <Harness />
    </VaultProvider>,
  );
  await waitFor(() => expect(vault?.isLoading).toBe(false));
  if (vault.sessionLocked) await act(async () => vault.unlockVault());
  await waitFor(() => expect(vault.sessionLocked).toBe(false));
}

const params = (secret: string, issuer: string, account: string): TotpParams => ({
  secret,
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  issuer,
  account,
});
const GH = params('JBSWY3DPEHPK3PXP', 'GitHub', 'alice');
const SLACK = params('KRSXG5CTMVRXEZLU', 'Slack', 'bob:work');

async function addLogin(label: string, secret: string) {
  await act(async () => {
    await vault.saveDraft({ ...createEmptyDraft('login'), label, username: 'alice', secret, notes: 'keep me' });
  });
  return vault.entries.find((e) => e.label === label)!;
}

async function run(items: TotpImportItem[]) {
  let result: Awaited<ReturnType<Vault['importTotpAccounts']>> = null;
  await act(async () => {
    result = await vault.importTotpAccounts(items);
  });
  return result as Awaited<ReturnType<Vault['importTotpAccounts']>>;
}

const stored = (kind: string, id: string) => mockStore.get(`local-secret-vault.${kind}.${id}`);
const realOS = Platform.OS;

beforeEach(() => {
  (Platform as { OS: string }).OS = 'android';
  mockStore.clear();
  mockFail = {};
  resetIndexCacheForTests();
  jest.clearAllMocks();
  mockAuth.mockResolvedValue({ success: true });
  mockUpsert.mockResolvedValue(undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterAll(() => {
  (Platform as { OS: string }).OS = realOS;
});

describe('importTotpAccounts', () => {
  it('adds a code to a login without touching the rest, and creates code-only logins', async () => {
    await mount();
    const login = await addLogin('GitHub', 'old-password');
    await act(async () => {
      await vault.saveDraft({
        ...createEmptyDraft('login'),
        id: login.id,
        createdAt: login.createdAt,
        label: 'GitHub',
        username: 'alice',
        secret: 'new-password',
        notes: 'keep me',
      });
    });
    const history = stored('history', login.id);
    expect(history).toContain('old-password');
    mockAuth.mockClear();
    mockUpsert.mockClear();

    const result = await run([
      { params: GH, targetId: login.id, label: 'GitHub' },
      // A name that is taken is made unique.
      { params: SLACK, targetId: null, label: 'GitHub' },
    ]);

    expect(result).toEqual({ created: 1, updated: 1 });
    expect(mockAuth).toHaveBeenCalledTimes(1);
    const updated = vault.entries.find((e) => e.id === login.id)!;
    expect(updated).toMatchObject({ label: 'GitHub', hasTotp: true, notes: 'keep me', historyCount: 1 });
    expect(updated.codeOnly).toBeUndefined();
    expect(stored('secret', login.id)).toBe('new-password');
    expect(stored('history', login.id)).toBe(history);
    expect(stored('totp', login.id)).toContain('secret=JBSWY3DPEHPK3PXP');

    const created = vault.entries.find((e) => e.id !== login.id)!;
    expect(created).toMatchObject({
      label: 'GitHub (bob:work)',
      username: 'bob:work',
      kind: 'login',
      codeOnly: true,
      hasTotp: true,
    });
    expect(stored('secret', created.id)).toBeUndefined();
    expect(stored('totp', created.id)).toContain('secret=KRSXG5CTMVRXEZLU');
    // Mirrored to Android autofill, and no secret reached the index.
    expect(mockUpsert.mock.calls.map((c) => c[0].id).sort()).toEqual([login.id, created.id].sort());
    expect(mockStore.get('local-secret-vault.index')).not.toContain('JBSWY3DPEHPK3PXP');
  });

  it('writes nothing when authentication is cancelled', async () => {
    await mount();
    mockAuth.mockResolvedValue({ success: false, error: 'user_cancel' });
    expect(await run([{ params: GH, targetId: null, label: 'GitHub' }])).toBeNull();
    expect(vault.entries).toHaveLength(0);
    expect([...mockStore.keys()].filter((k) => k.includes('.totp.'))).toEqual([]);
  });

  it('leaves a login whose password can’t be read, and says so', async () => {
    await mount();
    const login = await addLogin('GitHub', 'pw');
    mockFail = { read: (key) => key.endsWith(`.secret.${login.id}`) };
    const result = await run([
      { params: GH, targetId: login.id, label: 'GitHub' },
      { params: SLACK, targetId: null, label: 'Slack' },
    ]);
    mockFail = {};
    expect(result).toEqual({ created: 1, updated: 0 });
    expect(stored('secret', login.id)).toBe('pw');
    expect(stored('totp', login.id)).toBeUndefined();
    expect(vault.statusMessage).toEqual({ tone: 'error', text: 'Added 1 code. 1 code couldn’t be saved.' });
  });

  it('reports exactly which codes were saved when storage fails part way', async () => {
    await mount();
    mockFail = { write: (_key, value) => value.startsWith('otpauth:') && value.includes(SLACK.secret) };
    const result = await run([
      { params: GH, targetId: null, label: 'GitHub' },
      { params: SLACK, targetId: null, label: 'Slack' },
    ]);
    expect(result).toEqual({ created: 1, updated: 0 });
    expect(vault.entries.map((e) => e.label)).toEqual(['GitHub']);

    mockFail = { write: (_key, value) => value.startsWith('otpauth:') };
    expect(await run([{ params: SLACK, targetId: null, label: 'Slack' }])).toBeNull();
    expect(vault.entries).toHaveLength(1);
    expect(vault.statusMessage?.tone).toBe('error');
  });

  it('a login that no longer exists gets a new entry rather than losing the code', async () => {
    await mount();
    expect(await run([{ params: GH, targetId: 'secret_gone', label: 'GitHub' }])).toEqual({
      created: 1,
      updated: 0,
    });
    expect(vault.entries[0]).toMatchObject({ label: 'GitHub', codeOnly: true });
  });
});
