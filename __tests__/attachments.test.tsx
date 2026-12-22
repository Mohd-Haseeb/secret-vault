import { act, configure, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { resetIndexCacheForTests } from '../src/storage/vaultStorage';
import type { SecretDraft } from '../src/types';
import { removeOrphanedFiles, safeFileName } from '../src/storage/attachmentFiles';
import { eraseVaultStorage } from '../src/storage/eraseVault';
import { readEntriesForBackup } from '../src/vault/backupRead';
import { createEmptyDraft } from '../src/vault/vaultHelpers';
import { useVault, VaultProvider } from '../src/vault/VaultProvider';

configure({ asyncUtilTimeout: 5000 });

const mockStore = new Map<string, string>();
/** uri -> base64 content */
const mockDisk = new Map<string, string>();
const mockBackups = new Map<string, string>();

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => mockStore.get(key) ?? null),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    mockStore.delete(key);
  }),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  cacheDirectory: 'file:///cache/',
  EncodingType: { Base64: 'base64', UTF8: 'utf8' },
  getInfoAsync: jest.fn(async (uri: string) => {
    const content = mockDisk.get(uri);
    if (content !== undefined) {
      return { exists: true, size: Buffer.from(content, 'base64').length, modificationTime: 1 };
    }
    return { exists: [...mockDisk.keys()].some((key) => key.startsWith(uri)) };
  }),
  readAsStringAsync: jest.fn(async (uri: string) => {
    const content = mockDisk.get(uri);
    if (content === undefined) throw new Error('missing');
    return content;
  }),
  writeAsStringAsync: jest.fn(async (uri: string, content: string) => {
    mockDisk.set(uri, content);
  }),
  makeDirectoryAsync: jest.fn(async () => undefined),
  deleteAsync: jest.fn(async (uri: string) => {
    for (const key of [...mockDisk.keys()]) {
      if (key === uri || (uri.endsWith('/') && key.startsWith(uri))) mockDisk.delete(key);
    }
  }),
  readDirectoryAsync: jest.fn(async (dir: string) =>
    [...mockDisk.keys()].filter((key) => key.startsWith(dir)).map((key) => key.slice(dir.length)),
  ),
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
jest.mock('../src/storage/settingsStorage', () => {
  const settings = {
    lockTimeout: 'immediate',
    clipboardTimeout: '45s',
    requireAuthOnReveal: false,
    blockScreenshots: true,
    autofillEnabled: false,
    autofillCopyTotp: true,
    autofillOfferSave: true,
  };
  return {
    defaultVaultSettings: settings,
    loadVaultSettings: jest.fn(async () => settings),
    saveVaultSettings: jest.fn(async () => undefined),
  };
});
jest.mock('../src/backup/backupFile', () => ({
  writeBackupFile: async (name: string, text: string) => {
    mockBackups.set(`file:///backups/${name}`, text);
    return `file:///backups/${name}`;
  },
  readBackupFile: async (uri: string) => {
    const text = mockBackups.get(uri);
    if (text === undefined) throw new Error('missing');
    return text;
  },
  deleteBackupFile: async (uri: string) => {
    mockBackups.delete(uri);
  },
}));
jest.mock('../modules/vault-autofill', () => ({
  addWifiNetwork: async () => 'saved',
  copySensitiveText: async () => false,
  replaceAutofillCredentials: async () => undefined,
  upsertAutofillCredential: async () => undefined,
  upsertAutofillCredentials: async () => undefined,
  removeAutofillCredential: async () => undefined,
  clearAutofillCredentials: async () => undefined,
  isAutofillSupported: () => false,
  isAutofillServiceSelected: async () => false,
  openAutofillSettings: async () => true,
  openAutofillServicePicker: async () => true,
  disableAutofillService: async () => true,
  getBrowserAutofillModes: async () => [],
  openBrowserAutofillSettings: async () => true,
  setNativeVaultGate: async () => undefined,
  listPendingSaves: async () => [],
  getPendingSavePassword: async () => null,
  discardPendingSave: async () => undefined,
  consumeAutofillUsageEvents: async () => [],
  consumeVerifiedAppEvents: async () => [],
  getUnsyncedPasskeys: async () => [],
  markPasskeysSynced: async () => undefined,
  upsertNativePasskeys: async () => undefined,
  removeNativePasskey: async () => undefined,
  setAutofillOptions: async () => undefined,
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

let unmount: () => void = () => undefined;

async function mount() {
  ({ unmount } = await render(
    <VaultProvider>
      <Harness />
    </VaultProvider>,
  ));
  await waitFor(() => expect(vault?.isLoading).toBe(false));
}

beforeEach(() => {
  mockStore.clear();
  mockDisk.clear();
  mockBackups.clear();
  resetIndexCacheForTests();
});

const PASSWORD = 'correct horse battery';
const b64 = (text: string) => Buffer.from(text).toString('base64');
const stored = () => [...mockDisk.keys()].filter((key) => key.startsWith('file:///docs/.attachments/'));
const index = () => JSON.parse(mockStore.get('local-secret-vault.index') ?? '[]');

async function run<T>(task: () => Promise<T>): Promise<T> {
  let result!: T;
  await act(async () => {
    result = await task();
  });
  return result;
}

async function addLogin(label: string, patch: Partial<SecretDraft> = {}) {
  await run(() =>
    vault.saveDraft({
      ...createEmptyDraft('login'),
      label,
      username: `${label}@x.com`,
      secret: `password-for-${label}-A1!`,
      ...patch,
    }),
  );
  return vault.entries.find((entry) => entry.label === label)!.id;
}

async function attach(entryId: string, name: string, content: string) {
  const uri = `file:///cache/picked/${name}`;
  mockDisk.set(uri, b64(content));
  const ok = await run(() => vault.addAttachment(entryId, { uri, name, mime: 'text/plain' }));
  return { ok, uri };
}

const filesOf = (id: string) => vault.entries.find((entry) => entry.id === id)?.attachments ?? [];

const codesDraft = (value: string) => ({
  secretFields: [{ key: 'recoveryCodes', label: 'Recovery codes', value }],
});

describe('attachments', () => {
  it('stores a file encrypted, opens it again and removes it', async () => {
    await mount();
    const id = await addLogin('site');
    const { ok, uri } = await attach(id, '../.scan.txt', 'top secret scan');
    expect(ok).toBe(true);
    expect(mockDisk.has(uri)).toBe(false);
    expect(stored()).toHaveLength(1);
    expect(mockDisk.get(stored()[0])).not.toContain(b64('top secret scan'));
    const [meta] = filesOf(id);
    expect(meta).toMatchObject({ name: '_.scan.txt', size: 15 });
    expect(index()[0].attachments[0]).not.toHaveProperty('key');
    expect(mockStore.has(`local-secret-vault.attkeys.${id}`)).toBe(true);

    const opened = await run(() => vault.openAttachment(id, meta.id));
    expect(opened).toMatch(/^file:\/\/\/cache\/opened-attachments\//);
    expect(mockDisk.get(opened!)).toBe(b64('top secret scan'));

    expect(await run(() => vault.removeAttachment(id, meta.id))).toBe(true);
    expect(filesOf(id)).toEqual([]);
    expect(stored()).toEqual([]);
    expect(mockStore.has(`local-secret-vault.attkeys.${id}`)).toBe(false);
  });

  it('refuses a file over 5 MB without reading it', async () => {
    await mount();
    const id = await addLogin('site');
    const { ok } = await attach(id, 'big.bin', 'x'.repeat(5 * 1024 * 1024 + 1));
    expect(ok).toBe(false);
    expect(stored()).toEqual([]);
    expect(vault.statusMessage?.text).toContain('too large');
  });

  it('survives an edit and the trash, and goes with a permanent delete', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, 'a.txt', 'contents');
    const draft = await run(() => vault.loadDraftForEditing(vault.entries.find((e) => e.id === id)!));
    await run(() => vault.saveDraft({ ...draft!, label: 'renamed' }));
    expect(filesOf(id)).toHaveLength(1);
    await run(() => vault.deleteSecret(id));
    expect(stored()).toHaveLength(1);
    await run(() => vault.restoreDeletedSecret(id));
    expect(filesOf(id)).toHaveLength(1);
    await run(() => vault.deleteSecret(id));
    await run(() => vault.permanentlyDeleteSecret(id));
    expect(stored()).toEqual([]);
    expect(mockStore.has(`local-secret-vault.attkeys.${id}`)).toBe(false);
  });

  it('travels in a backup, restores, and counts a damaged file', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, 'a.txt', 'contents of a');
    const uri = (await run(() => vault.exportBackup(PASSWORD)))!;
    const file = JSON.parse(mockBackups.get(uri)!);
    const fileId = filesOf(id)[0].id;
    expect(Object.keys(file.attachments)).toEqual([fileId]);
    expect(await run(() => vault.verifyBackupFile(uri, PASSWORD))).toMatchObject({
      ok: true,
      fileCount: 1,
    });

    // A new phone.
    const restoreInto = async () => {
      unmount();
      mockStore.clear();
      mockDisk.clear();
      resetIndexCacheForTests();
      await mount();
      return run(() => vault.importBackup(uri, PASSWORD));
    };
    expect(await restoreInto()).toMatchObject({ imported: 1 });
    expect(vault.statusMessage).toMatchObject({ tone: 'success', text: 'Imported 1 entry.' });
    const opened = await run(() => vault.openAttachment(id, filesOf(id)[0].id));
    expect(mockDisk.get(opened!)).toBe(b64('contents of a'));

    const sealed: string = file.attachments[fileId];
    file.attachments[fileId] = (sealed[0] === 'A' ? 'B' : 'A') + sealed.slice(1);
    mockBackups.set(uri, JSON.stringify(file));
    expect(await run(() => vault.verifyBackupFile(uri, PASSWORD))).toMatchObject({
      ok: false,
      reason: 'damaged',
      damagedFiles: 1,
    });
    expect(await restoreInto()).toMatchObject({ imported: 1 });
    expect(vault.statusMessage?.text).toBe(
      'Imported 1 entry. 1 attached file couldn’t be restored.',
    );
    expect(filesOf(id)).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it('writes no attachments field for a vault without files', async () => {
    await mount();
    await addLogin('plain');
    const uri = (await run(() => vault.exportBackup(PASSWORD)))!;
    expect(JSON.parse(mockBackups.get(uri)!)).not.toHaveProperty('attachments');
  });

  it('makes no backup when a file can’t be read', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, 'a.txt', 'contents');
    mockDisk.delete(stored()[0]);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await readEntriesForBackup(vault.entries)).toEqual({
      ok: false,
      unreadable: 1,
      firstUnreadable: 'site',
      fileFailed: true,
    });
    expect(await run(() => vault.exportBackup(PASSWORD))).toBeNull();
    expect(vault.statusMessage?.text).toContain('“site” couldn’t be read');
    expect(mockBackups.size).toBe(0);
  });

  it('keeps a file that was still being added when its entry was deleted', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, 'a.txt', 'first');
    const uri = 'file:///cache/picked/b.txt';
    mockDisk.set(uri, b64('second'));
    await run(() =>
      Promise.all([
        vault.addAttachment(id, { uri, name: 'b.txt', mime: 'text/plain' }),
        vault.deleteSecret(id),
      ]),
    );
    await run(() => vault.undoDelete());
    const names = () => filesOf(id).map((file) => file.name);
    expect(names()).toEqual(['a.txt', 'b.txt']);
    const draft = await run(() => vault.loadDraftForEditing(vault.entries[0]));
    await run(() => vault.saveDraft({ ...draft!, notes: 'edited' }));
    expect(names()).toEqual(['a.txt', 'b.txt']);
    expect(index()[0].attachments).toHaveLength(2);
  });

  it('keeps a file that is added while its entry is being saved', async () => {
    await mount();
    const id = await addLogin('site');
    const draft = await run(() => vault.loadDraftForEditing(vault.entries[0]));
    const uri = 'file:///cache/picked/b.txt';
    mockDisk.set(uri, b64('second'));
    await run(() =>
      Promise.all([
        vault.addAttachment(id, { uri, name: 'b.txt', mime: 'text/plain' }),
        vault.saveDraft({ ...draft!, notes: 'edited' }),
      ]),
    );
    expect(filesOf(id)).toHaveLength(1);
    expect(index()[0]).toMatchObject({ notes: 'edited', attachments: [{ name: 'b.txt' }] });
  });

  it('restoring over a repaired index keeps the keys of files newer than the backup', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, 'a.txt', 'first');
    const uri = (await run(() => vault.exportBackup(PASSWORD)))!;
    await attach(id, 'b.txt', 'only copy');
    unmount();
    resetIndexCacheForTests();
    mockStore.set('local-secret-vault.index', '{broken');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    await mount();
    expect(await run(() => vault.recoverVaultIndex('backup'))).toBe(true);
    await run(() => vault.importBackup(uri, PASSWORD));
    const keys = JSON.parse(mockStore.get(`local-secret-vault.attkeys.${id}`)!);
    expect(Object.keys(keys)).toHaveLength(2);
  });

  it('restoring over a trashed entry never rewrites its good file', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, 'a.txt', 'first');
    const uri = (await run(() => vault.exportBackup(PASSWORD)))!;
    await run(() => vault.deleteSecret(id));
    const files = jest.requireMock('expo-file-system/legacy');
    files.writeAsStringAsync.mockClear();
    expect(await run(() => vault.importBackup(uri, PASSWORD))).toMatchObject({
      imported: 1,
      filesFailed: 0,
      filesOverLimit: 0,
    });
    expect(files.writeAsStringAsync).not.toHaveBeenCalled();
    expect(await run(() => vault.openAttachment(id, filesOf(id)[0].id))).not.toBeNull();
  });

  it('opens a file whose long name is cut at an emoji', async () => {
    await mount();
    const id = await addLogin('site');
    await attach(id, `${'a'.repeat(75)}\u{1F600}.pdf`, 'content');
    expect(filesOf(id)[0].name).toBe(`${'a'.repeat(75)}.pdf`);
    expect(await run(() => vault.openAttachment(id, filesOf(id)[0].id))).not.toBeNull();
    expect(safeFileName(`a\ud83d.pdf`)).toBe('a.pdf');
    expect(safeFileName('\u{1F600}.pdf')).toBe('\u{1F600}.pdf');
  });

  it('doesn’t open the editor when part of an entry can’t be read', async () => {
    await mount();
    const id = await addLogin('site', { totp: 'JBSWY3DPEHPK3PXP', ...codesDraft('aaa\nbbb') });
    const store = jest.requireMock('expo-secure-store');
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const part of ['fields', 'totp', 'secret']) {
      const broken = `local-secret-vault.${part}.${id}`;
      store.getItemAsync.mockImplementation(async (key: string) => {
        if (key === broken) throw new Error('keystore busy');
        return mockStore.get(key) ?? null;
      });
      expect(await run(() => vault.loadDraftForEditing(vault.entries[0]))).toBeNull();
      expect(vault.statusMessage?.text).toContain('can’t be edited right now');
    }
    store.getItemAsync.mockImplementation(async (key: string) => mockStore.get(key) ?? null);
    expect((await run(() => vault.loadDraftForEditing(vault.entries[0])))?.totp).toBeTruthy();
  });

  it('erases every entry, file and copy, even from an index too damaged to read', async () => {
    await mount();
    const id = await addLogin('site', codesDraft('aaa'));
    await attach(id, 'a.txt', 'first');
    mockStore.set('local-secret-vault.autoBackupKey', 'key');
    mockStore.set('local-secret-vault.index', `[{"id":"${id}","label":"si`);
    mockStore.delete('local-secret-vault.index.previous');
    await eraseVaultStorage();
    expect([...mockStore.keys()]).toEqual([]);
    expect(stored()).toEqual([]);
  });

  it('keeps files and recovery codes of both logins when merging', async () => {
    await mount();
    const keep = await addLogin('keep', codesDraft('aaa\nbbb'));
    const other = await addLogin('other', codesDraft('[x] bbb\nccc'));
    await attach(keep, 'k.txt', 'keep file');
    await attach(other, 'o.txt', 'other file');
    expect(await run(() => vault.mergeEntries(keep, [other]))).toBe(true);
    expect(filesOf(keep).map((file) => file.name)).toEqual(['k.txt', 'o.txt']);
    expect(stored()).toHaveLength(2);
    for (const file of filesOf(keep)) {
      expect(await run(() => vault.openAttachment(keep, file.id))).not.toBeNull();
    }
    const bundle = await run(() => vault.revealSecretBundle(keep));
    expect(bundle!.secretFields.find((f) => f.key === 'recoveryCodes')!.value).toBe(
      'aaa\n[x] bbb\nccc',
    );
  });

  it('marks a recovery code without touching the password or its history', async () => {
    await mount();
    const id = await addLogin('site', codesDraft('aaa\nbbb'));
    const before = index()[0];
    expect(await run(() => vault.setRecoveryCodeUsed(id, 1, true))).toBe(true);
    expect(mockStore.get(`local-secret-vault.secret.${id}`)).toBe('password-for-site-A1!');
    expect(mockStore.get(`local-secret-vault.fields.${id}`)).toContain('aaa\\n[x] bbb');
    expect(index()[0].passwordChangedAt).toBe(before.passwordChangedAt);
    expect(mockStore.has(`local-secret-vault.history.${id}`)).toBe(false);
  });

  it('only sweeps old files nothing refers to, and none when the vault can’t say', async () => {
    mockDisk.set('file:///docs/.attachments/att_old', 'AAAA');
    mockDisk.set('file:///docs/.attachments/att_used', 'AAAA');
    await removeOrphanedFiles(null);
    expect(stored()).toHaveLength(2);
    await removeOrphanedFiles(new Set(['att_used']), 1000);
    expect(stored()).toHaveLength(2);
    await removeOrphanedFiles(new Set(['att_used']));
    expect(stored()).toEqual(['file:///docs/.attachments/att_used']);
  });
});

describe('dismissed health warnings on save', () => {
  it('stay while the password does and go with a new one', async () => {
    await mount();
    const id = await addLogin('site');
    await run(() => vault.setHealthIgnored(id, ['weak']));
    const edit = async (patch: Partial<SecretDraft>) => {
      const draft = await run(() =>
        vault.loadDraftForEditing(vault.entries.find((e) => e.id === id)!),
      );
      expect(await run(() => vault.saveDraft({ ...draft!, ...patch }))).toBe(true);
    };
    await edit({ notes: 'still the same password' });
    expect(index()[0].healthIgnored).toEqual(['weak']);
    await edit({ secret: 'another-password-B2!' });
    expect(index()[0]).not.toHaveProperty('healthIgnored');
    expect(vault.entries[0].healthIgnored).toBeUndefined();
  });
});
