import mockNodeCrypto from 'crypto';

const mockSecure = new Map<string, string>();
const mockAsync = new Map<string, string>();
const mockFs = new Map<string, string>();
const mockFsState = { listFails: false, writeFails: false };

jest.mock('../modules/vault-autofill', () => ({
  deriveKeyPbkdf2Native: async (password: string, saltB64: string, iterations: number) =>
    mockNodeCrypto
      .pbkdf2Sync(password, Buffer.from(saltB64, 'base64'), iterations, 32, 'sha256')
      .toString('base64'),
}));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));
jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (k: string) => mockSecure.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockSecure.set(k, v);
  }),
  deleteItemAsync: jest.fn(async (k: string) => {
    mockSecure.delete(k);
  }),
}));
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (k: string) => mockAsync.get(k) ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    mockAsync.set(k, v);
  }),
  removeItem: jest.fn(async (k: string) => {
    mockAsync.delete(k);
  }),
}));

const FOLDER = 'content://com.android.externalstorage.documents/tree/primary%3ADocuments%2FBackups';
const docUri = (name: string) => `${FOLDER}/document/primary%3ADocuments%2FBackups%2F${name}`;
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  makeDirectoryAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
  writeAsStringAsync: jest.fn(async (uri: string, text: string) => {
    if (mockFsState.writeFails) throw new Error('disk full');
    mockFs.set(uri, text);
  }),
  deleteAsync: jest.fn(async (uri: string) => {
    mockFs.delete(uri);
  }),
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: jest.fn(async () => ({
      granted: true,
      directoryUri: FOLDER,
    })),
    readDirectoryAsync: jest.fn(async () => {
      if (mockFsState.listFails) throw new Error('permission revoked');
      return [...mockFs.keys()];
    }),
    createFileAsync: jest.fn(async (_folder: string, name: string) => {
      const uri = docUri(name);
      mockFs.set(uri, '');
      return uri;
    }),
  },
}));

import { Platform } from 'react-native';
import {
  autoBackupFileName,
  decryptBackup,
  encryptBackupWithKey,
  createBackupKeyMaterial,
  folderLabelFromUri,
  fileNameFromUri,
  isAutoBackupFileName,
  parseBackupPayload,
  rotateAutoBackups,
} from '../src/backup';
import { AUTO_BACKUP_KEY } from '../src/storage/autoBackupStorage';
import { sanitizeVaultSettings } from '../src/storage/settingsStorage';
import {
  AUTO_BACKUP_DEBOUNCE_MS,
  AUTO_BACKUP_STALE_MS,
  AutoBackupController,
} from '../src/vault/autoBackupController';
import type { BackupReadResult } from '../src/vault/backupRead';

const PASSWORD = 'correct horse battery';
const entry = (id: string) => ({
  summary: {
    id,
    label: `Label ${id}`,
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  secret: `secret-${id}`,
  secretFields: [],
  totp: null,
  history: [],
});

const backupFiles = () => [...mockFs.keys()].filter((u) => isAutoBackupFileName(fileNameFromUri(u)));

describe('auto backup crypto and files', () => {
  it('encrypts with a pre-derived key; the normal restore opens it with the password', async () => {
    const material = await createBackupKeyMaterial(PASSWORD, 100_000);
    const a = await encryptBackupWithKey('{"entries":[]}', material);
    const b = await encryptBackupWithKey('{"entries":[]}', material);
    const fa = JSON.parse(a);
    const fb = JSON.parse(b);
    expect(fa).toMatchObject({ format: 'secret-vault-backup', version: 1 });
    expect(fa.kdf.salt).toBe(fb.kdf.salt); // one salt, derived once
    expect(fa.cipher.iv).not.toBe(fb.cipher.iv); // fresh IV per file
    expect(await decryptBackup(a, PASSWORD)).toBe('{"entries":[]}');
    expect(await decryptBackup(b, PASSWORD)).toBe('{"entries":[]}');
    await expect(decryptBackup(a, 'wrong password!')).rejects.toMatchObject({ code: 'wrong-password' });
  });

  it('names files SecretVault-auto-YYYY-MM-DD-HHmm.svbackup in local time', () => {
    const name = autoBackupFileName(new Date(2026, 11, 3, 9, 5));
    expect(name).toBe('SecretVault-auto-2026-12-03-0905.svbackup');
    expect(isAutoBackupFileName(name)).toBe(true);
    expect(isAutoBackupFileName('SecretVault-auto-2026-12-03-0905 (1).svbackup')).toBe(true);
    expect(isAutoBackupFileName('secret-vault-2026-12-03.svbackup')).toBe(false);
    expect(isAutoBackupFileName('SecretVault-auto-notes.txt')).toBe(false);
  });

  it('reads names and folder labels from SAF URIs', () => {
    expect(fileNameFromUri(docUri('SecretVault-auto-2026-12-03-0905.svbackup'))).toBe(
      'SecretVault-auto-2026-12-03-0905.svbackup',
    );
    expect(folderLabelFromUri(FOLDER)).toBe('Documents › Backups');
    expect(folderLabelFromUri('content://com.android.externalstorage.documents/tree/primary%3A')).toBe(
      'Internal storage',
    );
    expect(folderLabelFromUri('content://com.google.android.apps.docs.storage/tree/abc')).toBe(
      'Google Drive folder',
    );
  });

  it('rotation keeps the newest 5 auto files, one older, and never touches other files', async () => {
    mockFs.clear();
    const names = [1, 2, 3, 4, 5, 6, 7].map((m) => `SecretVault-auto-2026-12-0${m}-1200.svbackup`);
    for (const n of names) mockFs.set(docUri(n), 'x');
    mockFs.set(docUri('secret-vault-2026-12-01.svbackup'), 'manual');
    mockFs.set(docUri('photos.zip'), 'other');
    const kept = await rotateAutoBackups([...mockFs.keys()], []);
    expect(kept.map((f) => f.name)).toEqual([...names.slice(2).reverse(), names[0]]);
    expect(backupFiles()).toHaveLength(6);
    expect(mockFs.has(docUri(names[0]))).toBe(true);
    expect(mockFs.has(docUri(names[1]))).toBe(false);
    expect(mockFs.has(docUri('secret-vault-2026-12-01.svbackup'))).toBe(true);
    expect(mockFs.has(docUri('photos.zip'))).toBe(true);
  });

  it('rotation also handles providers whose URIs hide file names via tracked files', async () => {
    mockFs.clear();
    const tracked = [1, 2, 3, 4, 5, 6, 7].map((m) => ({
      uri: `content://provider/doc/${m}`,
      name: `SecretVault-auto-2026-12-0${m}-1200.svbackup`,
    }));
    for (const t of tracked) mockFs.set(t.uri, 'x');
    mockFs.set('content://provider/doc/other', 'keep me');
    const kept = await rotateAutoBackups([...mockFs.keys()], tracked);
    expect(kept).toHaveLength(6);
    expect(mockFs.has('content://provider/doc/1')).toBe(true);
    expect(mockFs.has('content://provider/doc/2')).toBe(false);
    expect(mockFs.has('content://provider/doc/other')).toBe(true);
  });

  it('many quick backups never push out the older one, until it is over a month old', async () => {
    mockFs.clear();
    const name = (day: string, time: string) => `SecretVault-auto-2026-${day}-${time}.svbackup`;
    mockFs.set(docUri(name('11-20', '0900')), 'complete');
    for (let minute = 10; minute < 30; minute += 1) {
      mockFs.set(docUri(name('12-03', `12${minute}`)), 'partial');
      await rotateAutoBackups([...mockFs.keys()], []);
    }
    expect(backupFiles()).toHaveLength(6);
    expect(mockFs.get(docUri(name('11-20', '0900')))).toBe('complete');

    mockFs.set(docUri(name('12-25', '0900')), 'x');
    await rotateAutoBackups([...mockFs.keys()], []);
    expect(mockFs.has(docUri(name('11-20', '0900')))).toBe(false);
    expect(backupFiles()).toHaveLength(6);
  });
});

describe('settings', () => {
  it('defaults autoBackupEnabled to false and sanitises it', () => {
    expect(sanitizeVaultSettings({}).autoBackupEnabled).toBe(false);
    expect(sanitizeVaultSettings({ lockTimeout: '30s' }).autoBackupEnabled).toBe(false);
    expect(sanitizeVaultSettings({ autoBackupEnabled: true }).autoBackupEnabled).toBe(true);
    expect(sanitizeVaultSettings({ autoBackupEnabled: 'yes' }).autoBackupEnabled).toBe(false);
    expect(sanitizeVaultSettings({ autoBackupEnabled: true }).lockTimeout).toBe('immediate');
  });
});

describe('AutoBackupController', () => {
  const realOS = Platform.OS;
  let clock = Date.UTC(2026, 11, 3, 12, 0);
  let enabled = true;
  let locked = false;
  let entries: ReturnType<typeof entry>[] = [];
  let readResult: BackupReadResult | null = null;
  let changes: number;

  const make = () =>
    new AutoBackupController({
      isEnabled: () => enabled,
      isLocked: () => locked,
      readEntries: async () => readResult ?? { ok: true, entries: entries.map((e) => ({ ...e })) },
      appVersion: '1.2.3',
      onChange: () => {
        changes += 1;
      },
      now: () => clock,
    });

  const setUp = async (c: AutoBackupController) => {
    expect(await c.chooseFolder()).toBe(true);
    expect(await c.setPassword(PASSWORD)).toBe(true);
    return c.run();
  };

  beforeAll(() => {
    (Platform as { OS: string }).OS = 'android';
  });
  afterAll(() => {
    (Platform as { OS: string }).OS = realOS;
  });
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    jest.useFakeTimers();
    mockSecure.clear();
    mockAsync.clear();
    mockFs.clear();
    mockFsState.listFails = false;
    mockFsState.writeFails = false;
    clock = Date.UTC(2026, 11, 3, 12, 0);
    enabled = true;
    locked = false;
    entries = [entry('a'), entry('b')];
    readResult = null;
    changes = 0;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('sets up, writes a v1 file that restores with the password, and persists status', async () => {
    const c = make();
    await c.init();
    expect(await setUp(c)).toBe(true);

    const files = backupFiles();
    expect(files).toHaveLength(1);
    const payload = parseBackupPayload(await decryptBackup(mockFs.get(files[0]) as string, PASSWORD));
    expect(payload?.entries.map((e) => e.secret)).toEqual(['secret-a', 'secret-b']);
    expect(payload?.appVersion).toBe('1.2.3');

    // The password is never stored; only the derived key + salt.
    const stored = mockSecure.get(AUTO_BACKUP_KEY) as string;
    expect(stored).not.toContain(PASSWORD);
    expect(Object.keys(JSON.parse(stored)).sort()).toEqual(['iterations', 'key', 'salt']);

    const status = c.getStatus();
    expect(status).toMatchObject({
      enabled: true,
      configured: true,
      folderLabel: 'Documents › Backups',
      lastError: null,
      dirty: false,
    });
    expect(status.lastSuccessAt).not.toBeNull();

    // A fresh controller (app restart) sees the same status.
    const c2 = make();
    await c2.init();
    expect(c2.getStatus()).toMatchObject({ configured: true, lastSuccessAt: status.lastSuccessAt, dirty: false });
    c.dispose();
    c2.dispose();
  });

  it('debounces: the backup runs once, 45 s after the last change', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    expect(backupFiles()).toHaveLength(1);

    clock += 60_000;
    c.markDirty();
    await jest.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS - 5_000);
    c.markDirty(); // restarts the timer
    await jest.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS - 1_000);
    expect(backupFiles()).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(backupFiles()).toHaveLength(2);
    expect(c.getStatus().dirty).toBe(false);
    c.dispose();
  });

  it('backs up immediately when the app goes to the background and something changed', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    clock += 120_000;
    c.notifyBackground(); // not dirty: nothing
    await jest.advanceTimersByTimeAsync(10);
    expect(backupFiles()).toHaveLength(1);
    c.markDirty();
    c.notifyBackground();
    await jest.advanceTimersByTimeAsync(10);
    expect(backupFiles()).toHaveLength(2);
    // The debounce timer was cancelled.
    await jest.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS * 2);
    expect(backupFiles()).toHaveLength(2);
    c.dispose();
  });

  it('never runs while locked and catches up after unlock', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    clock += 120_000;
    locked = true;
    c.markDirty();
    await jest.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS * 2);
    c.notifyBackground();
    expect(await c.run()).toBe(false);
    await jest.advanceTimersByTimeAsync(10);
    expect(backupFiles()).toHaveLength(1);

    locked = false;
    c.notifyUnlocked();
    await jest.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS + 1_000);
    expect(backupFiles()).toHaveLength(2);
    c.dispose();
  });

  it('on open, backs up at once when dirty and the last backup is over 24 h old', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    c.markDirty();
    clock += AUTO_BACKUP_STALE_MS + 60_000;
    c.notifyForeground();
    await jest.advanceTimersByTimeAsync(10);
    expect(backupFiles()).toHaveLength(2);
    c.dispose();
  });

  it('writes no file and records an error when an entry cannot be read', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    clock += 120_000;
    readResult = { ok: false, unreadable: 1, firstUnreadable: 'Bank' };
    c.markDirty();
    expect(await c.run()).toBe(false);
    expect(backupFiles()).toHaveLength(1);
    expect(c.getStatus()).toMatchObject({ lastError: "1 entry couldn’t be read", dirty: true });
    readResult = null;
    expect(await c.run()).toBe(true);
    expect(c.getStatus()).toMatchObject({ lastError: null, dirty: false });
    expect(backupFiles()).toHaveLength(2);
    c.dispose();
  });

  it('reports a lost folder permission and a failed write', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    clock += 120_000;
    c.markDirty();
    mockFsState.listFails = true;
    expect(await c.run()).toBe(false);
    expect(c.getStatus().lastError).toBe('can’t reach the backup folder');
    mockFsState.listFails = false;
    mockFsState.writeFails = true;
    expect(await c.run()).toBe(false);
    expect(c.getStatus().lastError).toBe('couldn’t save the backup file');
    expect(backupFiles()).toHaveLength(1); // the half-written file was removed
    c.dispose();
  });

  it('never runs two backups at once', async () => {
    const c = make();
    await c.init();
    await c.chooseFolder();
    await c.setPassword(PASSWORD);
    const [x, y] = await Promise.all([c.run(), c.run()]);
    expect(x && y).toBe(true);
    expect(backupFiles()).toHaveLength(1);
    c.dispose();
  });

  it('keeps the newest 5 files and the first one across runs, leaving other files alone', async () => {
    mockFs.set(docUri('notes.txt'), 'mine');
    const c = make();
    await c.init();
    await setUp(c);
    const [first] = backupFiles();
    for (let i = 0; i < 8; i += 1) {
      clock += 2 * 60_000;
      c.markDirty();
      expect(await c.run()).toBe(true);
    }
    expect(backupFiles()).toHaveLength(6);
    expect(backupFiles()).toContain(first);
    expect(mockFs.has(docUri('notes.txt'))).toBe(true);
    c.dispose();
  });

  it('turning off deletes the key and stops backups; an empty vault writes nothing', async () => {
    const c = make();
    await c.init();
    await setUp(c);
    enabled = false;
    expect(await c.disable()).toBe(true);
    expect(mockSecure.has(AUTO_BACKUP_KEY)).toBe(false);
    clock += 120_000;
    c.markDirty();
    await jest.advanceTimersByTimeAsync(AUTO_BACKUP_DEBOUNCE_MS * 2);
    expect(backupFiles()).toHaveLength(1);
    expect(c.getStatus().configured).toBe(false);

    enabled = true;
    entries = [];
    expect(await c.setPassword(PASSWORD)).toBe(true);
    expect(await c.run()).toBe(true);
    expect(backupFiles()).toHaveLength(1);
    c.dispose();
  });

  it('rejects short passwords', async () => {
    const c = make();
    await c.init();
    expect(await c.setPassword('short')).toBe(false);
    expect(mockSecure.has(AUTO_BACKUP_KEY)).toBe(false);
    c.dispose();
  });
});
