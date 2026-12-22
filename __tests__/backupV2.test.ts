const mockNativeDerive = jest.fn();
const mockNativeArgon2 = jest.fn();
const mockPickIosBackupFolder = jest.fn();
const mockGetIosBackupFolderLabel = jest.fn();
const mockListIosBackupFolder = jest.fn();
const mockWriteIosBackupFile = jest.fn();
const mockDeleteIosBackupFile = jest.fn();

jest.mock('../modules/vault-autofill', () => ({
  deriveKeyPbkdf2Native: (...a: unknown[]) => mockNativeDerive(...a),
  deriveKeyArgon2idNative: (...a: unknown[]) => mockNativeArgon2(...a),
  pickIosBackupFolder: (...a: unknown[]) => mockPickIosBackupFolder(...a),
  getIosBackupFolderLabel: (...a: unknown[]) => mockGetIosBackupFolderLabel(...a),
  listIosBackupFolder: (...a: unknown[]) => mockListIosBackupFolder(...a),
  writeIosBackupFile: (...a: unknown[]) => mockWriteIosBackupFile(...a),
  deleteIosBackupFile: (...a: unknown[]) => mockDeleteIosBackupFile(...a),
}));

jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

const mockFs = new Map<string, string>();
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///docs/',
  makeDirectoryAsync: jest.fn(async () => undefined),
  readDirectoryAsync: jest.fn(async () => []),
  writeAsStringAsync: jest.fn(async (uri: string, text: string) => {
    mockFs.set(uri, text);
  }),
  deleteAsync: jest.fn(async (uri: string) => {
    mockFs.delete(uri);
  }),
  StorageAccessFramework: {
    requestDirectoryPermissionsAsync: jest.fn(async () => ({ granted: false, directoryUri: '' })),
    readDirectoryAsync: jest.fn(async () => []),
    createFileAsync: jest.fn(),
  },
}));

import { Platform } from 'react-native';
import {
  BACKUP_AAD_V2,
  BACKUP_KDF_ARGON2ID,
  BACKUP_VERSION_V2,
  BackupError,
  base64ToBytes,
  buildBackupPayload,
  bytesToBase64,
  decryptBackup,
  encryptBackup,
  encryptBackupV2,
  folderLabelFromUri,
  listBackupFolder,
  parseBackupFile,
  pickBackupFolder,
  rotateAutoBackups,
  verifyBackupText,
  writeAutoBackupFile,
} from '../src/backup';

const FAST_ARGON2 = { t: 1, m: 1024, p: 1 };

describe('backup v2 (Argon2id)', () => {
  beforeEach(() => {
    mockNativeDerive.mockResolvedValue(null);
    mockNativeArgon2.mockReset();
    mockNativeArgon2.mockResolvedValue(null);
  });

  it('uses the native Argon2id key when it returns 32 bytes, and JS otherwise (same key)', async () => {
    const { deriveBackupKeyArgon2id } = require('../src/backup/backupCrypto');
    const salt = Uint8Array.from({ length: 16 }, (_, i) => i);
    const js = await deriveBackupKeyArgon2id('pw', salt, FAST_ARGON2);
    expect(mockNativeArgon2).toHaveBeenCalledWith(
      'pw',
      Buffer.from(salt).toString('base64'),
      1,
      1024,
      1,
    );

    // Native output is used as is (the JS path isn't run).
    const argon2Mod = require('@noble/hashes/argon2.js');
    const spy = jest.spyOn(argon2Mod, 'argon2idAsync');
    mockNativeArgon2.mockResolvedValueOnce(Buffer.from(js).toString('base64'));
    expect(Buffer.from(await deriveBackupKeyArgon2id('pw', salt, FAST_ARGON2))).toEqual(
      Buffer.from(js),
    );
    expect(spy).not.toHaveBeenCalled();

    // A wrong-length native answer falls back to JS.
    mockNativeArgon2.mockResolvedValueOnce(Buffer.alloc(16).toString('base64'));
    expect(Buffer.from(await deriveBackupKeyArgon2id('pw', salt, FAST_ARGON2))).toEqual(
      Buffer.from(js),
    );
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('encrypts and decrypts v2 Argon2id envelopes and reports v2 metadata on verify', async () => {
    const payload = buildBackupPayload(
      [
        {
          summary: {
            id: 'e1',
            label: 'GitHub',
            tags: [],
            pinned: false,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
          secret: 'super-secret-pw',
          secretFields: [],
          totp: null,
          history: [],
        },
      ],
      '1.1.0',
      new Date('2026-12-01T00:00:00.000Z'),
    );
    const plaintext = JSON.stringify(payload);
    const text = await encryptBackup(plaintext, 'correct horse battery', {
      kdf: 'argon2id',
      argon2: FAST_ARGON2,
    });
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({
      format: 'secret-vault-backup',
      version: BACKUP_VERSION_V2,
      kdf: { name: BACKUP_KDF_ARGON2ID, t: 1, m: 1024, p: 1 },
      cipher: { name: 'AES-256-GCM', aad: BACKUP_AAD_V2 },
    });
    expect(base64ToBytes(parsed.kdf.salt)).toHaveLength(16);
    expect(text).not.toContain('super-secret-pw');

    expect(await decryptBackup(text, 'correct horse battery')).toBe(plaintext);
    await expect(decryptBackup(text, 'wrong-password-1')).rejects.toMatchObject({
      code: 'wrong-password',
    });

    expect(await verifyBackupText(text, 'correct horse battery')).toEqual({
      ok: true,
      entryCount: 1,
      exportedAt: '2026-12-01T00:00:00.000Z',
      version: 2,
      kdf: 'Argon2id',
    });
  });

  it('encryptBackupV2 rejects tampered ciphertext/AAD and validates Argon2id bounds', async () => {
    const text = await encryptBackupV2('{"entries":[]}', 'my-strong-password', FAST_ARGON2);
    const file = JSON.parse(text);

    // Tampered AAD causes wrong-password (GCM auth tag fails).
    await expect(
      decryptBackup(
        JSON.stringify({ ...file, cipher: { ...file.cipher, aad: 'tampered' } }),
        'my-strong-password',
      ),
    ).rejects.toMatchObject({ code: 'wrong-password' });

    // Tampered tag fails.
    const tag = base64ToBytes(file.cipher.tag);
    tag[0] ^= 0xff;
    await expect(
      decryptBackup(
        JSON.stringify({ ...file, cipher: { ...file.cipher, tag: bytesToBase64(tag) } }),
        'my-strong-password',
      ),
    ).rejects.toBeInstanceOf(BackupError);

    // Unsupported versions.
    for (const version of [0, 3, 99, 1.5]) {
      expect(() => parseBackupFile(JSON.stringify({ ...file, version }))).toThrow(
        expect.objectContaining({ code: 'unsupported-version' }),
      );
    }

    // Out-of-bounds Argon2id parameters.
    for (const kdf of [
      { ...file.kdf, name: 'PBKDF2-SHA256' },
      { ...file.kdf, t: 0 },
      { ...file.kdf, t: 17 },
      { ...file.kdf, m: 512 },
      { ...file.kdf, m: 1_048_577 },
      { ...file.kdf, p: 0 },
      { ...file.kdf, p: 9 },
    ]) {
      expect(() => parseBackupFile(JSON.stringify({ ...file, kdf }))).toThrow(
        expect.objectContaining({ code: 'invalid-format' }),
      );
    }
  });
});

describe('iOS bookmark backup folder and Documents guard', () => {
  const realOS = Platform.OS;
  beforeAll(() => {
    (Platform as { OS: string }).OS = 'ios';
  });
  afterAll(() => {
    (Platform as { OS: string }).OS = realOS;
  });
  beforeEach(() => {
    jest.clearAllMocks();
    mockFs.clear();
  });

  it('uses native security-scoped bookmark URIs and labels when available', async () => {
    mockPickIosBackupFolder.mockResolvedValue({
      uri: 'ios-bookmark://icloud-1',
      label: 'iCloud Drive › Vault Backups',
    });
    const uri = await pickBackupFolder();
    expect(uri).toBe('ios-bookmark://icloud-1');
    expect(folderLabelFromUri(uri!)).toBe('iCloud Drive › Vault Backups');

    mockListIosBackupFolder.mockResolvedValue([
      'ios-bookmark://icloud-1/SecretVault-auto-2026-12-01-1200.svbackup',
    ]);
    expect(await listBackupFolder('ios-bookmark://icloud-1')).toEqual([
      'ios-bookmark://icloud-1/SecretVault-auto-2026-12-01-1200.svbackup',
    ]);

    mockWriteIosBackupFile.mockResolvedValue(
      'ios-bookmark://icloud-1/SecretVault-auto-2026-12-02-1200.svbackup',
    );
    expect(
      await writeAutoBackupFile(
        'ios-bookmark://icloud-1',
        'SecretVault-auto-2026-12-02-1200.svbackup',
        'payload',
      ),
    ).toBe('ios-bookmark://icloud-1/SecretVault-auto-2026-12-02-1200.svbackup');

    mockDeleteIosBackupFile.mockResolvedValue(true);
    const listing = [1, 2, 3, 4, 5, 6, 7].map(
      (d) => `ios-bookmark://icloud-1/SecretVault-auto-2026-12-0${d}-1200.svbackup`,
    );
    const kept = await rotateAutoBackups(listing, []);
    expect(kept).toHaveLength(6);
    expect(mockDeleteIosBackupFile.mock.calls).toEqual([
      ['ios-bookmark://icloud-1/SecretVault-auto-2026-12-02-1200.svbackup'],
    ]);
  });

  it('falls back to Documents/Backups/ when native picker is unavailable and guards paths strictly', async () => {
    mockPickIosBackupFolder.mockResolvedValue(null);
    const folder = await pickBackupFolder();
    expect(folder).toBe('file:///docs/Backups/');

    // Rejects path traversal and nested names.
    await expect(
      writeAutoBackupFile('file:///docs/Backups/', '../escape.svbackup', 'x'),
    ).rejects.toThrow(/Invalid/);
    await expect(
      writeAutoBackupFile('file:///docs/Backups/', 'nested/file.svbackup', 'x'),
    ).rejects.toThrow(/Invalid/);

    const okUri = await writeAutoBackupFile(
      'file:///docs/Backups/',
      'SecretVault-auto-2026-12-01-1200.svbackup',
      'data',
    );
    expect(okUri).toBe('file:///docs/Backups/SecretVault-auto-2026-12-01-1200.svbackup');
    expect(mockFs.get(okUri)).toBe('data');
  });

  it('resolves Documents/Backups/ at call time, not from the stored (old container) path', async () => {
    const stale = 'file:///var/old-container/Documents/Backups/';
    const fs = require('expo-file-system/legacy') as { readDirectoryAsync: jest.Mock };

    // Written into today's folder, never the stored path.
    const uri = await writeAutoBackupFile(stale, 'SecretVault-auto-2026-12-03-1200.svbackup', 'x');
    expect(uri).toBe('file:///docs/Backups/SecretVault-auto-2026-12-03-1200.svbackup');
    expect([...mockFs.keys()].some((key) => key.startsWith(stale))).toBe(false);

    // Listed from today's folder.
    fs.readDirectoryAsync.mockResolvedValueOnce(['SecretVault-auto-2026-12-03-1200.svbackup']);
    expect(await listBackupFolder(stale)).toEqual([
      'file:///docs/Backups/SecretVault-auto-2026-12-03-1200.svbackup',
    ]);
    expect(fs.readDirectoryAsync).toHaveBeenLastCalledWith('file:///docs/Backups/');

    // Tracked refs with the old container path are rotated at today's path.
    const tracked = [1, 2, 3, 4, 5, 6, 7].map((d) => ({
      uri: `${stale}SecretVault-auto-2026-11-0${d}-1200.svbackup`,
      name: `SecretVault-auto-2026-11-0${d}-1200.svbackup`,
    }));
    const kept = await rotateAutoBackups([], tracked);
    expect(kept.map((file) => file.uri)).toEqual(
      [7, 6, 5, 4, 3, 1].map((d) => `file:///docs/Backups/SecretVault-auto-2026-11-0${d}-1200.svbackup`),
    );
    const del = (require('expo-file-system/legacy') as { deleteAsync: jest.Mock }).deleteAsync;
    expect(del).toHaveBeenCalledWith(
      'file:///docs/Backups/SecretVault-auto-2026-11-02-1200.svbackup',
      { idempotent: true },
    );
  });
});
