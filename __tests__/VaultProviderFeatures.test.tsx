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
const mockClearCredentials = jest.fn(async (..._args: unknown[]) => undefined);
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
  clearAutofillCredentials: (...a: unknown[]) => mockClearCredentials(...a),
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

describe('VaultProvider features', () => {
  it('stores template fields, totp and metadata, syncing totp to autofill', async () => {
    await mount();
    const draft = login({ totp: 'jbsw y3dp ehpk 3pxp' });
    expect(await save(draft)).toBe(true);
    const entry = vault.entries[0];
    expect(entry.kind).toBe('login');
    expect(entry.hasTotp).toBe(true);
    expect(entry.passwordChangedAt).toBe(entry.createdAt);
    expect(keysFor(entry.id)).toEqual([
      `local-secret-vault.secret.${entry.id}`,
      `local-secret-vault.totp.${entry.id}`,
    ]);
    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ totp: expect.stringContaining('JBSWY3DPEHPK3PXP') }),
    );
    expect(JSON.stringify([...mockStore.entries()].filter(([k]) => k.endsWith('index')))).not.toContain(
      'JBSWY3DP',
    );
  });

  it('saves a code-only login (2FA, no password) and the Codes view reveals and copies it', async () => {
    await mount();
    // No password and no 2FA: still refused.
    expect(await save(login({ secret: '' }))).toBe(false);
    expect(await save(login({ secret: '  ', totp: 'JBSWY3DPEHPK3PXP' }))).toBe(true);
    const entry = vault.entries[0];
    expect(entry.codeOnly).toBe(true);
    expect(entry.hasTotp).toBe(true);
    expect(mockStore.get(`local-secret-vault.secret.${entry.id}`) ?? '').toBe('');
    // Android mirrors it for 2FA fills (native never offers its empty password); the iOS
    // extension only fills passwords, so it doesn't get it. jest-expo runs as iOS.
    const { Platform } = require('react-native');
    if (Platform.OS === 'android') {
      expect(mockUpsert).toHaveBeenLastCalledWith(expect.objectContaining({ id: entry.id, password: '' }));
    } else {
      expect(mockUpsert).not.toHaveBeenCalledWith(expect.objectContaining({ id: entry.id }));
    }

    let codes: Record<string, { secret: string }> | null = null;
    await act(async () => {
      codes = await vault.revealAllTotp();
    });
    expect(codes![entry.id].secret).toBe('JBSWY3DPEHPK3PXP');
    // Revealing all codes isn't "viewing" every entry.
    expect(vault.entries[0].lastViewedAt).toBeUndefined();

    const { setStringAsync } = require('expo-clipboard');
    await act(async () => {
      expect(await vault.copyTotpValue(entry.id, codes![entry.id] as never)).toBe(true);
    });
    expect(setStringAsync).toHaveBeenLastCalledWith(expect.stringMatching(/^\d{6}$/));
    expect(vault.entries[0].lastCopiedAt).toBeDefined();
    // Unknown entry: nothing copied.
    await act(async () => {
      expect(await vault.copyTotpValue('nope', codes![entry.id] as never)).toBe(false);
    });

    // Nothing is stored for the missing password: opening and editing the entry must still work.
    await act(async () => {
      expect(await vault.revealSecretBundle(entry.id)).toMatchObject({
        secret: '',
        totp: expect.stringContaining('JBSWY3DPEHPK3PXP'),
      });
    });

    // Adding a password later turns it back into a normal login.
    await save({ ...login({ totp: 'JBSWY3DPEHPK3PXP' }), id: entry.id, createdAt: entry.createdAt });
    expect(vault.entries[0].codeOnly).toBeUndefined();
    expect(vault.entries[0].historyCount).toBe(0);
  });

  it('rejects invalid 2FA secrets and wifi without ssid', async () => {
    await mount();
    expect(await save(login({ totp: 'otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP' }))).toBe(false);
    expect(vault.statusMessage?.text).toBe("That 2FA secret isn’t valid");
    const wifi = { ...createEmptyDraft('wifi'), label: 'Home', secret: 'pw12345678' };
    expect(await save(wifi)).toBe(false);
    wifi.fields = wifi.fields.map((f) => (f.key === 'ssid' ? { ...f, value: 'HomeNet' } : f));
    expect(await save(wifi)).toBe(true);
  });

  it('pushes history only when the value changes, capped at 10', async () => {
    await mount();
    await save(login());
    const id = vault.entries[0].id;
    const first = vault.entries[0].passwordChangedAt;

    // Unchanged value: no history, passwordChangedAt untouched.
    await save({ ...login(), id, createdAt: vault.entries[0].createdAt, notes: 'x' });
    expect(vault.entries[0].historyCount).toBe(0);
    expect(vault.entries[0].passwordChangedAt).toBe(first);

    for (let i = 0; i < 12; i += 1) {
      await save({
        ...login({ secret: `Another-Pass-${i}-!xyz` }),
        id,
        createdAt: vault.entries[0].createdAt,
      });
    }
    expect(vault.entries[0].historyCount).toBe(10);
    let history: Awaited<ReturnType<Vault['loadPasswordHistory']>> = null;
    await act(async () => {
      history = await vault.loadPasswordHistory(id);
    });
    expect(history).toHaveLength(10);
    expect(history![0].value).toBe('Another-Pass-10-!xyz');
    expect(vault.entries[0].passwordChangedAt).not.toBe(first);
  });

  it('loads a full draft for editing with template fields merged', async () => {
    await mount();
    const card = {
      ...createEmptyDraft('card'),
      label: 'Visa',
      secret: '4111111111111111',
      secretFields: createEmptyDraft('card').secretFields.map((f) =>
        f.key === 'cvv' ? { ...f, value: '123' } : f,
      ),
    };
    await save(card);
    let draft: SecretDraft | null = null;
    await act(async () => {
      draft = await vault.loadDraftForEditing(vault.entries[0]);
    });
    expect(draft!.kind).toBe('card');
    expect(draft!.fields.map((f) => f.key)).toEqual(['holder', 'expiry']);
    expect(draft!.secretFields.find((f) => f.key === 'cvv')?.value).toBe('123');
    expect(draft!.secretFields.find((f) => f.key === 'pin')?.value).toBe('');
  });

  it('soft-deletes to trash keeping keys, undo restores, and permanent delete clears every key', async () => {
    await mount();
    await save(login({ totp: 'JBSWY3DPEHPK3PXP' }));
    const id = vault.entries[0].id;
    await save({ ...login({ secret: 'brand-new-Secret-1!', totp: 'JBSWY3DPEHPK3PXP' }), id, createdAt: vault.entries[0].createdAt });
    const before = new Map(mockStore);
    await act(async () => {
      expect(await vault.deleteSecret(id)).toBe(true);
    });
    expect(vault.entries).toHaveLength(0);
    expect(vault.trashedEntries).toHaveLength(1);
    expect(keysFor(id)).toHaveLength(3);
    await act(async () => {
      await vault.undoDelete();
    });
    expect(vault.entries).toHaveLength(1);
    expect(vault.trashedEntries).toHaveLength(0);
    expect(keysFor(id)).toHaveLength(3);
    for (const key of keysFor(id)) {
      expect(mockStore.get(key)).toBe(before.get(key));
    }

    await act(async () => {
      expect(await vault.deleteSecret(id)).toBe(true);
    });
    await act(async () => {
      expect(await vault.permanentlyDeleteSecret(id)).toBe(true);
    });
    expect(vault.trashedEntries).toHaveLength(0);
    expect(keysFor(id)).toEqual([]);
  });

  it('records viewed / copied metadata without touching updatedAt', async () => {
    await mount();
    await save(login());
    const { id, updatedAt } = vault.entries[0];
    await act(async () => {
      await vault.revealSecret(id);
      await vault.copySecret(id);
    });
    await waitFor(() => expect(vault.entries[0].lastCopiedAt).toBeDefined());
    expect(vault.entries[0].lastViewedAt).toBeDefined();
    expect(vault.entries[0].updatedAt).toBe(updatedAt);
  });

  it('analyzes password health', async () => {
    await mount();
    // Short but not in the bundled common-password list ('abc' would count as common).
    await save(login({ label: 'A', secret: 'qz7k' }));
    await save(login({ label: 'B', secret: 'Shared-Passw0rd-xyz!', websites: 'b.com' }));
    await save(login({ label: 'C', secret: 'Shared-Passw0rd-xyz!', websites: 'c.com', totp: 'JBSWY3DPEHPK3PXP' }));
    let report: Awaited<ReturnType<Vault['analyzePasswordHealth']>> = null;
    await act(async () => {
      report = await vault.analyzePasswordHealth();
    });
    expect(report!.checkedCount).toBe(3);
    expect(report!.weak).toHaveLength(1);
    expect(report!.common).toHaveLength(0);
    expect(report!.reused).toHaveLength(1);
    expect(report!.withoutTotp).toHaveLength(2);
    expect(report!.score).toBe(0);
  });

  it('exports and imports an encrypted backup with merge rules', async () => {
    await mount();
    await save(login({ totp: 'JBSWY3DPEHPK3PXP' }));
    await save(login({ label: 'Other', websites: 'o.com', secret: 'Other-Secret-Pass-9!' }));
    const original = [...vault.entries];

    let uri: string | null = null;
    await act(async () => {
      expect(await vault.exportBackup('short')).toBeNull();
      uri = await vault.exportBackup('a long enough password');
    });
    expect(uri).toMatch(/secret-vault-\d{4}-\d{2}-\d{2}\.svbackup$/);
    const fileText = mockFiles.get(uri!)!;
    expect(fileText).not.toContain('Other-Secret-Pass-9!');

    // Wrong password.
    await act(async () => {
      expect(await vault.importBackup(uri!, 'not the password!')).toBeNull();
    });
    expect(vault.statusMessage?.text).toBe('Wrong password or damaged backup');

    // A copy that never finished: not blamed on the password.
    mockFiles.set('file:///cache/cut.svbackup', fileText.slice(0, -100));
    mockFiles.set('file:///cache/empty.svbackup', '');
    for (const [file, message] of [
      ['cut', /^Part of that backup is missing/],
      ['empty', /^That file is empty/],
    ] as const) {
      await act(async () => {
        expect(await vault.importBackup(`file:///cache/${file}.svbackup`, 'a long enough password')).toBeNull();
      });
      expect(vault.statusMessage?.text).toMatch(message);
    }
    expect(vault.entries).toHaveLength(2);

    // Importing into the same vault: everything exists already.
    let result: Awaited<ReturnType<Vault['importBackup']>> = null;
    await act(async () => {
      result = await vault.importBackup(uri!, 'a long enough password');
    });
    expect(result).toEqual({ imported: 0, skippedExisting: 2, renamed: 0, filesFailed: 0, filesOverLimit: 0 });

    // Delete one entry, add a colliding label with a different id, then import.
    const target = original.find((e) => e.label === 'GitHub')!;
    await act(async () => {
      await vault.deleteSecret(target.id);
    });
    await save(login({ label: 'github', websites: 'zzz.com', secret: 'zzz-Secret-Pass-77!' }));
    await act(async () => {
      result = await vault.importBackup(uri!, 'a long enough password');
    });
    expect(result).toEqual({ imported: 1, skippedExisting: 1, renamed: 1, filesFailed: 0, filesOverLimit: 0 });
    expect(vault.entries.map((e) => e.label)).toContain('GitHub (imported)');
    expect(keysFor(target.id)).toHaveLength(2); // secret + totp

    // After sharing, the receiving app may still be reading it.
    await act(async () => {
      await vault.discardExportedBackup(uri!, { afterSharing: true });
    });
    expect(mockFiles.has(uri!)).toBe(true);
    await act(async () => {
      await vault.discardExportedBackup(uri!);
    });
    expect(mockFiles.has(uri!)).toBe(false);
  }, 20_000); // two 600k-iteration PBKDF2 runs in JS; slow under parallel load

  it('turns pending saves into drafts, matches logins and applies the new password', async () => {
    mockGetPendingSaves.mockResolvedValue([
      {
        id: 'p1',
        username: 'ME@x.com',
        password: 'from-autofill-1',
        webDomain: 'github.com',
        displayName: 'github.com',
        createdAt: 2,
      },
      {
        id: 'p0',
        username: 'someone',
        password: 'pw',
        packageName: 'com.insta',
        displayName: 'instagram',
        createdAt: 1,
      },
    ]);
    await mount();
    await waitFor(() => expect(vault.pendingSaves).toHaveLength(2));
    expect(vault.pendingSaves.map((p) => p.id)).toEqual(['p0', 'p1']);

    let draft: SecretDraft | null = null;
    await act(async () => {
      draft = await vault.draftFromPendingSave('p0');
    });
    expect(draft).toMatchObject({
      kind: 'login',
      label: 'Instagram',
      username: 'someone',
      secret: 'pw',
      websites: 'com.insta',
    });
    expect(vault.findPendingSaveMatch('p0')).toBeNull();

    await save(login({ websites: 'github.com' }));
    const entry = vault.entries[0];
    expect(vault.findPendingSaveMatch('p1')?.id).toBe(entry.id);
    await act(async () => {
      expect(await vault.applyPendingSaveToEntry('p1', entry.id)).toBe(true);
    });
    expect(mockDiscardPendingSave).toHaveBeenCalledWith('p1');
    expect(vault.entries[0].historyCount).toBe(1);
    expect(mockStore.get(`local-secret-vault.secret.${entry.id}`)).toBe('from-autofill-1');
    expect(vault.pendingSaves.map((p) => p.id)).toEqual(['p0']);

    await act(async () => {
      expect(await vault.saveDraft(draft!, { pendingSaveId: 'p0' })).toBe(true);
    });
    expect(mockDiscardPendingSave).toHaveBeenCalledWith('p0');
    expect(vault.pendingSaves).toEqual([]);
  });

  describe('one-tap autofill saves (pending saves with a targetId)', () => {
    let foreground: () => Promise<void>;
    let pendingNative: Record<string, unknown>[];

    beforeEach(() => {
      const { AppState } = require('react-native');
      let listener: ((state: string) => void) | null = null;
      jest.spyOn(AppState, 'addEventListener').mockImplementation(((
        _event: string,
        cb: (state: string) => void,
      ) => {
        listener = cb;
        return { remove: jest.fn() };
      }) as never);
      foreground = async () => {
        await act(async () => {
          listener!('background');
          listener!('active');
        });
      };
      // Behaves like the native store: discard removes the item.
      pendingNative = [];
      mockGetPendingSaves.mockImplementation(async () => pendingNative.map((p) => ({ ...p })));
      mockDiscardPendingSave.mockImplementation(async (id: string) => {
        pendingNative = pendingNative.filter((p) => p.id !== id);
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('creates a new login under the native id without asking, and lists only reviews', async () => {
      pendingNative = [
        {
          id: 'p-new',
          username: 'me@x.com',
          password: 'captured-pw-1',
          webDomain: 'github.com',
          packageName: null,
          displayName: 'github.com',
          createdAt: 1,
          targetId: 'secret_t1',
        },
        {
          id: 'p-review',
          username: 'someone',
          password: 'pw',
          webDomain: 'bank.com',
          packageName: 'com.shady.webview',
          displayName: 'bank.com',
          createdAt: 2,
          targetId: null,
        },
      ];
      await mount();
      await waitFor(() => expect(vault.entries).toHaveLength(1));
      const entry = vault.entries[0];
      expect(entry).toMatchObject({
        id: 'secret_t1',
        kind: 'login',
        label: 'GitHub',
        needsReview: true,
        username: 'me@x.com',
        websites: ['github.com'],
        historyCount: 0,
      });
      expect(mockStore.get('local-secret-vault.secret.secret_t1')).toBe('captured-pw-1');
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'secret_t1', password: 'captured-pw-1' }),
      );
      expect(mockRemoveCredential).not.toHaveBeenCalled();
      expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-new');
      expect(mockDiscardPendingSave).not.toHaveBeenCalledWith('p-review');
      await waitFor(() => expect(vault.pendingSaves.map((p) => p.id)).toEqual(['p-review']));
      expect(vault.statusMessage).toEqual({
        tone: 'success',
        text: 'Saved login for github.com',
        entryId: 'secret_t1',
      });
    });

    it('clears the review marker when the entry is reviewed, and when saved in the editor', async () => {
      pendingNative = [
        { id: 'p1', username: 'a@x.com', password: 'pw-1', webDomain: 'accounts.google.com', packageName: null, displayName: 'accounts.google.com', createdAt: 1, targetId: 'secret_r1' },
      ];
      await mount();
      await waitFor(() => expect(vault.entries).toHaveLength(1));
      expect(vault.entries[0]).toMatchObject({ label: 'Google', needsReview: true });
      await act(async () => {
        await vault.markEntryReviewed('secret_r1');
      });
      expect(vault.entries[0].needsReview).toBeUndefined();
      const stored = JSON.parse(mockStore.get('local-secret-vault.entries') ?? '[]');
      if (Array.isArray(stored) && stored.length) expect(stored[0].needsReview).toBeUndefined();
    });

    it('clears the review marker when the entry is saved in the editor', async () => {
      pendingNative = [
        { id: 'p1', username: 'a@x.com', password: 'pw-1', webDomain: 'github.com', packageName: null, displayName: 'github.com', createdAt: 1, targetId: 'secret_r2' },
      ];
      await mount();
      await waitFor(() => expect(vault.entries[0]?.needsReview).toBe(true));
      let draft!: SecretDraft;
      await act(async () => {
        draft = (await vault.loadDraftForEditing(vault.entries[0]))!;
      });
      await save({ ...draft, label: 'My GitHub' });
      expect(vault.entries[0]).toMatchObject({ label: 'My GitHub' });
      expect(vault.entries[0].needsReview).toBeUndefined();
    });

    it('updates an existing login in place, keeping the old password in history', async () => {
      await mount();
      await save(login({ secret: 'old-password-1', totp: 'jbsw y3dp ehpk 3pxp' }));
      const { id } = vault.entries[0];
      mockUpsert.mockClear();
      pendingNative = [
        {
          id: 'p-upd',
          username: 'me@x.com',
          password: 'new-password-2',
          webDomain: 'github.com',
          displayName: 'github.com',
          createdAt: 5,
          targetId: id,
        },
      ];
      await foreground();
      await waitFor(() => expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-upd'));
      expect(vault.entries).toHaveLength(1);
      expect(vault.entries[0].historyCount).toBe(1);
      expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('new-password-2');
      expect(
        JSON.parse(mockStore.get(`local-secret-vault.history.${id}`)!)[0].value,
      ).toBe('old-password-1');
      // 2FA kept, and mirrored with the new password.
      expect(mockStore.has(`local-secret-vault.totp.${id}`)).toBe(true);
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ id, password: 'new-password-2', totp: expect.any(String) }),
      );
      expect(vault.pendingSaves).toEqual([]);
      expect(vault.statusMessage?.text).toBe('Updated password for github.com');
      expect(vault.statusMessage?.entryId).toBe(id);
      // An update doesn't mark an existing entry as new.
      expect(vault.entries[0].needsReview).toBeUndefined();
    });

    it('updates the login JS matches and removes the native orphan it was saved to', async () => {
      await mount();
      await save(login({ secret: 'old-password-1' }));
      const { id } = vault.entries[0];
      pendingNative = [
        {
          id: 'p-orphan',
          username: 'ME@x.com',
          password: 'new-password-3',
          webDomain: 'gist.github.com',
          displayName: 'gist.github.com',
          createdAt: 5,
          targetId: 'secret_native_only',
        },
      ];
      await foreground();
      await waitFor(() => expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-orphan'));
      expect(vault.entries.map((e) => e.id)).toEqual([id]);
      expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('new-password-3');
      expect(mockRemoveCredential).toHaveBeenCalledWith('secret_native_only');
    });

    it('applies once when load and foreground refresh at the same time', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      pendingNative = [
        {
          id: 'p-once',
          username: 'me@x.com',
          password: 'captured-pw-1',
          webDomain: 'github.com',
          displayName: 'github.com',
          createdAt: 1,
          targetId: 'secret_once',
        },
      ];
      const snapshot = pendingNative.map((p) => ({ ...p }));
      mockGetPendingSaves.mockImplementationOnce(async () => {
        await gate;
        return snapshot;
      });
      await mount();
      await foreground();
      await act(async () => {
        release();
      });
      await waitFor(() => expect(vault.entries).toHaveLength(1));
      // The foreground call arrived mid-run: one re-read, nothing applied twice.
      expect(mockGetPendingSaves).toHaveBeenCalledTimes(2);
      expect(mockDiscardPendingSave).toHaveBeenCalledTimes(1);
      expect(
        mockUpsert.mock.calls.filter(([c]) => (c as { id: string }).id === 'secret_once'),
      ).toHaveLength(1);
    });

    it('leaves a failed one for the sheet; dismissing it removes the native copy', async () => {
      const SecureStore = require('expo-secure-store');
      await mount();
      await save(login({ secret: 'old-password-1' }));
      const { id } = vault.entries[0];
      // The vault value can't be read, so the update must not happen.
      SecureStore.getItemAsync.mockImplementation(async (key: string) => {
        if (key === `local-secret-vault.secret.${id}`) throw new Error('keystore');
        return mockStore.get(key) ?? null;
      });
      pendingNative = [
        {
          id: 'p-fail',
          username: 'me@x.com',
          password: 'new-password-4',
          webDomain: 'github.com',
          displayName: 'github.com',
          createdAt: 5,
          targetId: id,
        },
      ];
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      await foreground();
      await waitFor(() => expect(vault.pendingSaves.map((p) => p.id)).toEqual(['p-fail']));
      expect(vault.pendingSaves[0].targetId).toBe(id);
      expect(mockDiscardPendingSave).not.toHaveBeenCalled();
      expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('old-password-1');

      // Dismissed: the native copy (already holding the new password) is re-mirrored
      // from the vault once the value is readable again.
      SecureStore.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
      mockUpsert.mockClear();
      await act(async () => {
        await vault.dismissPendingSave('p-fail');
      });
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ id, password: 'old-password-1' }),
      );
      expect(vault.pendingSaves).toEqual([]);
    });

    const capture = (over: Record<string, unknown>) => ({
      id: 'p-x',
      username: 'me@x.com',
      password: 'captured-pw-1',
      webDomain: 'github.com',
      packageName: null,
      displayName: 'github.com',
      createdAt: 1,
      targetId: 'secret_n1',
      ...over,
    });

    it('picks a label no other entry has: site, then site (username), then a number', async () => {
      await mount();
      await save(login({ label: 'GitHub', websites: 'example.org', username: 'first' }));
      pendingNative = [capture({ id: 'p1', username: 'second', targetId: 'secret_n1', createdAt: 1 })];
      await foreground();
      await waitFor(() => expect(vault.entries).toHaveLength(2));
      expect(vault.entries.map((e) => e.label)).toContain('GitHub (second)');
      pendingNative = [capture({ id: 'p2', username: 'second', webDomain: 'github.com', targetId: 'secret_n2', createdAt: 2, password: 'x' })];
      // Same username on the same site updates; a third account takes the number.
      pendingNative = [capture({ id: 'p3', username: 'third', targetId: 'secret_n3', createdAt: 3 })];
      await foreground();
      await waitFor(() => expect(vault.entries).toHaveLength(3));
      expect(vault.entries.map((e) => e.label)).toContain('GitHub (third)');
      // The username variant is taken too: falls back to the number.
      pendingNative = [capture({ id: 'p4', username: 'third ', webDomain: 'github.com', packageName: null, targetId: 'secret_n4', createdAt: 4 })];
      await save(login({ label: 'GitHub (fourth)', username: 'zz', websites: 'zz.com' }));
      pendingNative = [capture({ id: 'p5', username: 'fourth', webDomain: 'a.github.com', targetId: 'secret_n5', createdAt: 5 })];
      await foreground();
      await waitFor(() => expect(vault.entries).toHaveLength(5));
      expect(vault.entries.find((e) => e.id === 'secret_n5')?.label).toBe('GitHub 2');
    });

    it('does not write, add history or toast when the captured password is unchanged', async () => {
      await mount();
      await save(login({ secret: 'same-password-1' }));
      const { id, updatedAt } = vault.entries[0];
      mockUpsert.mockClear();
      const SecureStore = require('expo-secure-store');
      const writes = () =>
        SecureStore.setItemAsync.mock.calls.filter(([k]: [string]) => k.includes(id)).length;
      const before = writes();
      pendingNative = [capture({ id: 'p-same', password: 'same-password-1', targetId: id })];
      await foreground();
      await waitFor(() => expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-same'));
      expect(writes()).toBe(before);
      expect(vault.entries[0].updatedAt).toBe(updatedAt);
      expect(vault.entries[0].historyCount ?? 0).toBe(0);
      expect(vault.statusMessage?.text).not.toBe('Updated password for github.com');
    });

    it('brings dismissed health warnings back when a save changes the password, not when it is the same', async () => {
      await mount();
      await save(login({ secret: 'old-password-1' }));
      const { id } = vault.entries[0];
      const dismiss = () =>
        act(async () => {
          expect(await vault.setHealthIgnored(id, ['weak', 'reused'])).toBe(true);
        });

      // One-tap save, written without opening the app.
      await dismiss();
      pendingNative = [capture({ id: 'p-one-tap', password: 'new-password-2', targetId: id })];
      await foreground();
      await waitFor(() => expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-one-tap'));
      expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('new-password-2');
      expect(vault.entries[0].healthIgnored).toBeUndefined();

      // Reviewed in the app: the same password keeps the choice, another one drops it.
      await dismiss();
      for (const [pendingId, password, kept] of [
        ['p-same', 'new-password-2', ['weak', 'reused']],
        ['p-other', 'new-password-3', undefined],
      ] as const) {
        pendingNative = [capture({ id: pendingId, password, targetId: null })];
        await foreground();
        await waitFor(() => expect(vault.pendingSaves.map((p) => p.id)).toEqual([pendingId]));
        await act(async () => {
          expect(await vault.applyPendingSaveToEntry(pendingId, id)).toBe(true);
        });
        expect(vault.entries[0].healthIgnored).toEqual(kept);
      }
    });

    it('stores captured app certs on create and unions them into an existing entry', async () => {
      const certA = 'A'.repeat(43);
      const certB = 'B'.repeat(43);
      await mount();
      pendingNative = [
        capture({ id: 'p-app', webDomain: null, packageName: 'com.example.app', displayName: 'Example', targetId: 'secret_app', appCerts: { 'com.example.app': [certA] } }),
      ];
      await foreground();
      await waitFor(() => expect(vault.entries).toHaveLength(1));
      expect(vault.entries[0].appCerts).toEqual({ 'com.example.app': [certA] });
      pendingNative = [
        capture({ id: 'p-app2', webDomain: null, packageName: 'com.example.app', displayName: 'Example', targetId: 'secret_app', password: 'newer-pw', appCerts: { 'com.example.app': [certB] }, createdAt: 9 }),
      ];
      await foreground();
      await waitFor(() => expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-app2'));
      // A package that already has certs never gains a second signer without device auth.
      expect(vault.entries[0].appCerts).toEqual({ 'com.example.app': [certA] });
    });

    it('adds captured certs only for a package that has none stored', async () => {
      const certA = 'A'.repeat(43);
      await mount();
      await save(login({ label: 'Mixed', websites: 'github.com, com.example.app' }));
      const id = vault.entries[0].id;
      pendingNative = [
        capture({ id: 'p-cert', webDomain: null, packageName: 'com.example.app', displayName: 'Example', targetId: id, password: 'other-pw', appCerts: { 'com.example.app': [certA] } }),
      ];
      await foreground();
      await waitFor(() => expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-cert'));
      expect(vault.entries[0].appCerts).toEqual({ 'com.example.app': [certA] });
    });

    it('carries appCerts of a review save into the draft and the updated entry', async () => {
      const certA = 'A'.repeat(43);
      await mount();
      pendingNative = [
        capture({ id: 'p-rev', webDomain: null, packageName: 'dev.foo.app', displayName: 'Foo', targetId: null, appCerts: { 'dev.foo.app': [certA] } }),
      ];
      await foreground();
      await waitFor(() => expect(vault.pendingSaves).toHaveLength(1));
      expect(vault.pendingSaves[0].appCerts).toEqual({ 'dev.foo.app': [certA] });
      let draft: Awaited<ReturnType<typeof vault.draftFromPendingSave>> = null;
      await act(async () => {
        draft = await vault.draftFromPendingSave('p-rev');
      });
      expect(draft).toMatchObject({ websites: 'dev.foo.app', appCerts: { 'dev.foo.app': [certA] } });
    });

    it('applies a capture that arrives while a refresh is running', async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      mockGetPendingSaves.mockImplementationOnce(async () => {
        await gate;
        return [];
      });
      await mount();
      pendingNative = [capture({ id: 'p-late', targetId: 'secret_late' })];
      await foreground();
      await act(async () => {
        release();
      });
      await waitFor(() => expect(vault.entries.map((e) => e.id)).toEqual(['secret_late']));
    });

    it('keeps autofill on, and the native store, while a saved login is still pending', async () => {
      await mount();
      pendingNative = [capture({ id: 'p-review', targetId: null })];
      await foreground();
      await waitFor(() => expect(vault.pendingSaves).toHaveLength(1));
      let stayedOn = false;
      await act(async () => {
        stayedOn = await vault.setAutofillEnabled(false);
      });
      expect(stayedOn).toBe(true);
      expect(mockClearCredentials).not.toHaveBeenCalled();
      // The settings dialog explains it (Review / Turn off anyway), not a toast.
      expect(vault.statusMessage).toBeNull();
      expect(vault.getPendingSaveCount()).toBe(1);
    });

    it('re-shows the pending sheet on a review request', async () => {
      await mount();
      const before = vault.pendingReviewRequest;
      act(() => vault.requestPendingSaveReview());
      expect(vault.pendingReviewRequest).toBe(before + 1);
    });

    it('turn off anyway discards the waiting saves, then wipes', async () => {
      await mount();
      pendingNative = [capture({ id: 'p-review', targetId: null })];
      await foreground();
      await waitFor(() => expect(vault.pendingSaves).toHaveLength(1));
      let stayedOn = true;
      await act(async () => {
        stayedOn = await vault.setAutofillEnabled(false, { discardPending: true });
      });
      expect(stayedOn).toBe(false);
      expect(mockDiscardPendingSave).toHaveBeenCalledWith('p-review');
      expect(vault.pendingSaves).toEqual([]);
      expect(mockClearCredentials).toHaveBeenCalled();
    });

    it('never wipes when the pending list cannot be read', async () => {
      await mount();
      pendingNative = [capture({ id: 'p-review', targetId: null })];
      await foreground();
      await waitFor(() => expect(vault.pendingSaves).toHaveLength(1));
      mockGetPendingSaves.mockImplementation(async () => {
        throw new Error('keystore hiccup');
      });
      let stayedOn = false;
      await act(async () => {
        stayedOn = await vault.setAutofillEnabled(false, { discardPending: true });
      });
      expect(stayedOn).toBe(true);
      expect(mockClearCredentials).not.toHaveBeenCalled();
      expect(mockDiscardPendingSave).not.toHaveBeenCalled();
      // The previous list is kept.
      expect(vault.pendingSaves).toHaveLength(1);
      expect(vault.statusMessage?.text).toMatch(/Could not read the saved logins/);
      await act(async () => {
        stayedOn = await vault.setAutofillEnabled(false);
      });
      expect(stayedOn).toBe(true);
      expect(mockClearCredentials).not.toHaveBeenCalled();
    });

    it('applies captured logins first when autofill is turned off, then clears', async () => {
      await mount();
      pendingNative = [capture({ id: 'p-turnoff', targetId: 'secret_off' })];
      let stayedOn = true;
      await act(async () => {
        stayedOn = await vault.setAutofillEnabled(false);
      });
      expect(stayedOn).toBe(false);
      expect(vault.entries.map((e) => e.id)).toContain('secret_off');
      expect(mockClearCredentials).toHaveBeenCalled();
    });
  });

  it('applies autofill usage events as lastAutofilledAt (max per id)', async () => {
    const { AppState } = require('react-native');
    let listener: ((state: string) => void) | null = null;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _event: string,
      cb: (state: string) => void,
    ) => {
      listener = cb;
      return { remove: jest.fn() };
    }) as never);
    await mount();
    await save(login());
    const { id, updatedAt } = vault.entries[0];
    mockConsumeUsageEvents.mockResolvedValue([
      { id, at: Date.parse('2026-05-01T00:00:00.000Z') },
      { id, at: Date.parse('2026-05-03T00:00:00.000Z') },
      { id: 'unknown', at: 5 },
    ]);
    await act(async () => {
      listener!('background');
      listener!('active');
    });
    await waitFor(() =>
      expect(vault.entries[0].lastAutofilledAt).toBe('2026-05-03T00:00:00.000Z'),
    );
    expect(vault.entries[0].updatedAt).toBe(updatedAt);
    const index = JSON.parse(mockStore.get('local-secret-vault.index')!);
    expect(index[0].lastAutofilledAt).toBe('2026-05-03T00:00:00.000Z');
  });

  it('pushes autofill options to the native layer', async () => {
    await mount();
    await waitFor(() =>
      expect(mockSetAutofillOptions).toHaveBeenCalledWith({
        copyTotpAfterFill: true,
        offerSave: true,
        enabled: true,
      }),
    );
    await act(async () => {
      await vault.updateSettings({ autofillCopyTotp: false });
    });
    expect(mockSetAutofillOptions).toHaveBeenLastCalledWith({
      copyTotpAfterFill: false,
      offerSave: true,
      enabled: true,
    });
  });

  it('saves an open Wi-Fi network without a password and reveals it as empty', async () => {
    await mount();
    const wifi = createEmptyDraft('wifi');
    wifi.label = 'Cafe';
    wifi.fields = wifi.fields.map((f) =>
      f.key === 'ssid' ? { ...f, value: 'CafeNet' } : f.key === 'security' ? { ...f, value: 'nopass' } : f,
    );
    expect(await save(wifi)).toBe(true);
    const id = vault.entries[0].id;
    expect(mockStore.has(`local-secret-vault.secret.${id}`)).toBe(false);
    let bundle: Awaited<ReturnType<Vault['revealSecretBundle']>> = null;
    await act(async () => {
      bundle = await vault.revealSecretBundle(id);
    });
    expect(bundle).not.toBeNull();
    expect(bundle!.secret).toBe('');
  });

  function homeWifi(): SecretDraft {
    const wifi = createEmptyDraft('wifi');
    wifi.label = 'Home';
    wifi.secret = 'correct horse battery';
    wifi.fields = wifi.fields.map((f) =>
      f.key === 'ssid' ? { ...f, value: 'HomeNet' } : f.key === 'security' ? { ...f, value: 'WPA' } : f,
    );
    return wifi;
  }

  it('hands a Wi-Fi network to the system save dialog with its password', async () => {
    await mount();
    expect(await save(homeWifi())).toBe(true);
    let joined = false;
    await act(async () => {
      joined = await vault.joinWifiNetwork(vault.entries[0].id);
    });
    expect(joined).toBe(true);
    expect(mockAddWifi).toHaveBeenCalledWith({
      ssid: 'HomeNet',
      security: 'WPA',
      password: 'correct horse battery',
    });
    expect(vault.statusMessage?.text).toContain('Saved HomeNet');
  });

  it('reports a declined or unsupported Wi-Fi join without claiming success', async () => {
    await mount();
    expect(await save(homeWifi())).toBe(true);
    const id = vault.entries[0].id;
    mockAddWifi.mockResolvedValueOnce('cancelled');
    let joined = true;
    await act(async () => {
      joined = await vault.joinWifiNetwork(id);
    });
    expect(joined).toBe(false);
    expect(vault.statusMessage).toBeNull();

    mockAddWifi.mockResolvedValueOnce('unsupported');
    await act(async () => {
      joined = await vault.joinWifiNetwork(id);
    });
    expect(joined).toBe(false);
    expect(vault.statusMessage?.text).toContain("can’t add this network");
  });

  it('does not try to join an entry that is not a Wi-Fi network', async () => {
    await mount();
    await save(login());
    let joined = true;
    await act(async () => {
      joined = await vault.joinWifiNetwork(vault.entries[0].id);
    });
    expect(joined).toBe(false);
    expect(mockAddWifi).not.toHaveBeenCalled();
  });

  it('shares a Wi-Fi QR as a PNG and schedules the temp file for removal', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] });
    try {
      await mount();
      mockClearWifiQr.mockClear();
      let shared = false;
      await act(async () => {
        shared = await vault.shareWifiQrImage('HomeNet', 'WIFI:T:WPA;S:HomeNet;P:x;;');
      });
      expect(shared).toBe(true);
      expect(mockWriteWifiQr).toHaveBeenCalledWith('HomeNet', 'WIFI:T:WPA;S:HomeNet;P:x;;');
      expect(mockShareAsync).toHaveBeenCalledWith(
        'file:///cache/wifi-share/Wi-Fi%20HomeNet.png',
        expect.objectContaining({ mimeType: 'image/png' }),
      );
      // Kept while the receiving app may still be reading it, then removed.
      expect(mockClearWifiQr).not.toHaveBeenCalled();
      act(() => {
        jest.advanceTimersByTime(10 * 60 * 1000);
      });
      expect(mockClearWifiQr).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('still requires a password for a secured Wi-Fi network', async () => {
    await mount();
    const wifi = createEmptyDraft('wifi');
    wifi.label = 'Home';
    wifi.fields = wifi.fields.map((f) => (f.key === 'ssid' ? { ...f, value: 'HomeNet' } : f));
    expect(await save(wifi)).toBe(false);
  });

  it('ignores a second Save while the first is still writing', async () => {
    await mount();
    let first = false;
    let second = true;
    await act(async () => {
      [first, second] = await Promise.all([vault.saveDraft(login()), vault.saveDraft(login())]);
    });
    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(vault.entries).toHaveLength(1);
  });

  it('keeps password history when it cannot be read during a save', async () => {
    await mount();
    await save(login());
    const id = vault.entries[0].id;
    await save({ ...login({ secret: 'Second-Pass-123!' }), id, createdAt: vault.entries[0].createdAt });
    expect(mockStore.get(`local-secret-vault.history.${id}`)).toBeDefined();

    const SecureStore = require('expo-secure-store') as { getItemAsync: jest.Mock };
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('keystore busy');
    });
    expect(
      await save({ ...login({ secret: 'Third-Pass-123!' }), id, createdAt: vault.entries[0].createdAt }),
    ).toBe(false);
    expect(JSON.parse(mockStore.get(`local-secret-vault.history.${id}`)!)).toHaveLength(1);
    expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('Second-Pass-123!');
  });

  it('refuses to create a backup when an entry cannot be read', async () => {
    await mount();
    await save(login());
    await save(login({ label: 'Other' }));
    const SecureStore = require('expo-secure-store') as { getItemAsync: jest.Mock };
    SecureStore.getItemAsync.mockImplementationOnce(async () => {
      throw new Error('keystore busy');
    });
    let uri: string | null = 'x';
    await act(async () => {
      uri = await vault.exportBackup('a long enough password');
    });
    expect(uri).toBeNull();
    expect(vault.statusMessage?.text).toContain("couldn’t be read");
    expect(mockFiles.size).toBe(0);
  });

  it('deletes an entry whose value is missing', async () => {
    await mount();
    await save(login());
    const id = vault.entries[0].id;
    mockStore.delete(`local-secret-vault.secret.${id}`);
    let ok = false;
    await act(async () => {
      ok = await vault.deleteSecret(id);
    });
    expect(ok).toBe(true);
    expect(vault.entries).toHaveLength(0);
  });

  it('stores passwords exactly as entered, including spaces', async () => {
    await mount();
    await save(login({ secret: '  spaced pass  ' }));
    const id = vault.entries[0].id;
    expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('  spaced pass  ');
  });
});
