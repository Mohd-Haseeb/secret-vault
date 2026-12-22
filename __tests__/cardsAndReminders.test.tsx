import { act, render, waitFor } from '@testing-library/react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import React from 'react';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';
import type { SecretDraft, VaultSettings } from '../src/types';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

const mockStore = new Map<string, string>();
const mockFiles = new Map<string, string>();
/** The native card store. */
const mockCards = new Map<string, any>();
const mockReplaceCards = jest.fn();
const mockUpsertCard = jest.fn();
const mockClearCards = jest.fn();
const mockClearCredentials = jest.fn();
const mockSchedule = jest.fn();
const mockCancel = jest.fn();
const mockPermission = jest.fn();
const mockRequestPermission = jest.fn();
let mockSettings: Partial<VaultSettings> = {};
const mockSaveSettings = jest.fn();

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
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn(), setStringAsync: jest.fn() }));
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1 },
  authenticateAsync: jest.fn(async () => ({ success: true })),
  getEnrolledLevelAsync: jest.fn(async () => 1),
  hasHardwareAsync: jest.fn(async () => true),
}));
jest.mock('../src/storage/settingsStorage', () => {
  const defaults = {
    lockTimeout: '60s',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: true,
    autofillCopyTotp: true,
    autofillOfferSave: true,
    autoBackupEnabled: false,
    autofillCards: false,
    expiryReminders: false,
  };
  return {
    defaultVaultSettings: defaults,
    loadVaultSettings: jest.fn(async () => ({ ...defaults, ...mockSettings })),
    saveVaultSettings: (...a: unknown[]) => mockSaveSettings(...a),
  };
});
jest.mock('../src/backup/backupFile', () => ({
  writeBackupFile: async (name: string, text: string) => {
    mockFiles.set(`file:///cache/${name}`, text);
    return `file:///cache/${name}`;
  },
  readBackupFile: async (uri: string) => mockFiles.get(uri),
  deleteBackupFile: async () => undefined,
}));
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: async () => undefined }));
jest.mock('../modules/vault-autofill', () => ({
  isAutofillSupported: () => true,
  isAutofillServiceSelected: async () => true,
  getBrowserAutofillModes: async () => [],
  setAutofillOptions: async () => undefined,
  setNativeVaultGate: async () => undefined,
  copySensitiveText: async () => false,
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: async () => undefined,
  upsertAutofillCredentials: async () => undefined,
  removeAutofillCredential: async () => undefined,
  clearAutofillCredentials: (...a: unknown[]) => mockClearCredentials(...a),
  listPendingSaves: async () => [],
  getPendingSaves: async () => [],
  consumeAutofillUsageEvents: async () => [],
  consumeVerifiedAppEvents: async () => [],
  getUnsyncedPasskeys: async () => [],
  markPasskeysSynced: async () => undefined,
  upsertNativePasskeys: async () => undefined,
  removeNativePasskey: async () => undefined,
  isCardAutofillSupported: () => true,
  replaceAutofillCards: (...a: unknown[]) => mockReplaceCards(...a),
  upsertAutofillCard: (...a: unknown[]) => mockUpsertCard(...a),
  removeAutofillCard: async (id: string) => {
    mockCards.delete(id);
  },
  clearAutofillCards: (...a: unknown[]) => mockClearCards(...a),
  listAutofillCards: async () => [...mockCards.values()].map(({ id, revision }) => ({ id, revision })),
  areRemindersSupported: () => true,
  scheduleReminders: (...a: unknown[]) => mockSchedule(...a),
  cancelReminders: (...a: unknown[]) => mockCancel(...a),
  getNotificationPermission: () => mockPermission(),
  requestNotificationPermission: () => mockRequestPermission(),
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

async function mount(settings: Partial<VaultSettings> = {}) {
  mockSettings = settings;
  vault = undefined as unknown as Vault;
  render(
    <VaultProvider>
      <Harness />
    </VaultProvider>,
  );
  await waitFor(() => expect(vault?.isLoading).toBe(false));
}

function card(overrides: Partial<SecretDraft> = {}, values: Record<string, string> = {}): SecretDraft {
  const draft = createEmptyDraft('card');
  const all: Record<string, string> = {
    holder: 'A Holder',
    expiry: '08/99',
    cvv: '987',
    pin: '4321',
    ...values,
  };
  return {
    ...draft,
    label: 'Visa',
    secret: '4111111111111234',
    notes: 'private note',
    fields: draft.fields.map((f) => ({ ...f, value: all[f.key] ?? '' })),
    secretFields: draft.secretFields.map((f) => ({ ...f, value: all[f.key] ?? '' })),
    ...overrides,
  };
}

async function run<T>(action: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await action();
  });
  return result;
}

const save = (draft: SecretDraft) => run(() => vault.saveDraft(draft));
const copied = () => [...mockCards.values()];

beforeEach(() => {
  mockStore.clear();
  mockFiles.clear();
  mockCards.clear();
  resetIndexCacheForTests();
  jest.clearAllMocks();
  mockReplaceCards.mockImplementation(async (cards: any[]) => {
    mockCards.clear();
    cards.forEach((c) => mockCards.set(c.id, c));
  });
  mockUpsertCard.mockImplementation(async (c: any) => {
    mockCards.set(c.id, c);
  });
  mockClearCards.mockImplementation(async () => mockCards.clear());
  mockClearCredentials.mockImplementation(async () => mockCards.clear());
  mockSchedule.mockResolvedValue(undefined);
  mockCancel.mockResolvedValue(undefined);
  mockPermission.mockResolvedValue('granted');
  mockRequestPermission.mockResolvedValue('granted');
  mockSaveSettings.mockResolvedValue(undefined);
});

describe('Fill payment cards', () => {
  it('asks first, then copies number, expiry, name and code, never the PIN or notes', async () => {
    await mount();
    await save(card());
    expect(mockUpsertCard).not.toHaveBeenCalled();
    jest.mocked(LocalAuthentication.authenticateAsync).mockClear();

    expect(await run(() => vault.setCardAutofillEnabled(true))).toBe(true);

    expect(LocalAuthentication.authenticateAsync).toHaveBeenCalledTimes(1);
    expect(vault.settings.autofillCards).toBe(true);
    expect(copied()).toEqual([
      {
        id: vault.entries[0].id,
        label: 'Visa',
        number: '4111111111111234',
        holder: 'A Holder',
        expiry: '08/99',
        cvv: '987',
        revision: expect.any(String),
      },
    ]);
    expect(JSON.stringify(copied())).not.toMatch(/4321|private note/);
  });

  it('copies nothing when authentication fails', async () => {
    await mount();
    await save(card());
    jest.mocked(LocalAuthentication.authenticateAsync).mockResolvedValueOnce({
      success: false,
      error: 'user_cancel',
    });
    expect(await run(() => vault.setCardAutofillEnabled(true))).toBe(false);
    expect(mockReplaceCards).not.toHaveBeenCalled();
    expect(vault.settings.autofillCards).toBe(false);
  });

  it('follows create, edit, delete, undo, trash restore and batch delete', async () => {
    await mount({ autofillCards: true });
    await save(card());
    const id = vault.entries[0].id;
    await waitFor(() => expect(mockCards.get(id)?.cvv).toBe('987'));

    const draft = await run(() => vault.loadDraftForEditing(vault.entries[0]));
    await save({
      ...draft!,
      secretFields: draft!.secretFields.map((f) => (f.key === 'cvv' ? { ...f, value: '111' } : f)),
    });
    await waitFor(() => expect(mockCards.get(id)?.cvv).toBe('111'));

    await run(() => vault.deleteSecret(id));
    await waitFor(() => expect(copied()).toEqual([]));
    await run(() => vault.undoDelete());
    await waitFor(() => expect(mockCards.get(id)?.cvv).toBe('111'));

    await run(() => vault.batchDeleteEntries([id]));
    await waitFor(() => expect(copied()).toEqual([]));
    await run(() => vault.restoreDeletedSecret(id));
    await waitFor(() => expect(mockCards.get(id)?.number).toBe('4111111111111234'));
  });

  it('copies cards restored from a backup', async () => {
    await mount({ autofillCards: true });
    await save(card());
    const id = vault.entries[0].id;
    const uri = await run(() => vault.exportBackup('a long enough password'));
    await run(() => vault.deleteSecret(id));
    await run(() => vault.permanentlyDeleteSecret(id));
    await waitFor(() => expect(copied()).toEqual([]));

    await run(() => vault.importBackup(uri!, 'a long enough password'));
    await waitFor(() => expect(mockCards.get(id)?.cvv).toBe('987'));
  });

  it('wipes the cards when turned off, and stays on when the wipe fails', async () => {
    await mount({ autofillCards: true });
    await save(card());
    await waitFor(() => expect(copied()).toHaveLength(1));

    mockClearCards.mockRejectedValueOnce(new Error('disk'));
    expect(await run(() => vault.setCardAutofillEnabled(false))).toBe(true);
    expect(vault.settings.autofillCards).toBe(true);
    expect(mockSaveSettings.mock.calls.at(-1)![0].autofillCards).toBe(true);

    expect(await run(() => vault.setCardAutofillEnabled(false))).toBe(false);
    expect(vault.settings.autofillCards).toBe(false);
    expect(copied()).toEqual([]);
  });

  it('goes off with autofill', async () => {
    await mount({ autofillCards: true });
    await save(card());
    await run(() => vault.setAutofillEnabled(false));
    expect(vault.settings.autofillEnabled).toBe(false);
    expect(vault.settings.autofillCards).toBe(false);
    expect(copied()).toEqual([]);
  });

  it('keeps no card natively when the switch is off at launch', async () => {
    mockCards.set('left-over', { id: 'left-over', revision: 'r' });
    await mount();
    await waitFor(() => expect(mockClearCards).toHaveBeenCalled());
    expect(copied()).toEqual([]);
  });

  it('re-copies a card the native store dropped', async () => {
    await mount({ autofillCards: true });
    await save(card());
    await waitFor(() => expect(copied()).toHaveLength(1));
    mockCards.clear();
    await save(card({ label: 'Second', secret: '5500000000000004' }));
    await waitFor(() => expect(copied()).toHaveLength(2));
  });
});

describe('Expiry reminders', () => {
  const settle = { timeout: 4000 };

  it('stays off when notifications are refused', async () => {
    mockPermission.mockResolvedValue('denied');
    mockRequestPermission.mockResolvedValue('denied');
    await mount();
    expect(await run(() => vault.setExpiryReminders(true))).toBe(false);
    expect(mockRequestPermission).toHaveBeenCalled();
    expect(vault.settings.expiryReminders).toBe(false);
    expect(mockSchedule).not.toHaveBeenCalled();
  });

  it('schedules times only, reschedules when they change, and cancels when off', async () => {
    mockPermission.mockResolvedValue('denied');
    await mount();
    await save(card());
    expect(await run(() => vault.setExpiryReminders(true))).toBe(true);

    await waitFor(() => expect(mockSchedule).toHaveBeenCalledTimes(1), settle);
    const [times] = mockSchedule.mock.calls[0];
    expect(times).toEqual([new Date(2099, 7, 1, 10).getTime()]);

    // A change that moves no reminder does not reschedule.
    await run(() => vault.togglePinned(vault.entries[0]));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 1300)));
    expect(mockSchedule).toHaveBeenCalledTimes(1);

    await save(card({ label: 'Other', secret: '5500000000000004' }, { expiry: '10/99' }));
    await waitFor(() => expect(mockSchedule).toHaveBeenCalledTimes(2), settle);
    expect(mockSchedule.mock.calls[1][0]).toHaveLength(2);

    mockCancel.mockClear();
    await run(() => vault.setExpiryReminders(false));
    await waitFor(() => expect(mockCancel).toHaveBeenCalled());
  });
});
