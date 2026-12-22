import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64 } from '../src/shared/base64';
import { BackupError, decryptBackup, kdfId, parseBackupFile } from '../src/shared/backup';
import { openWithKey, openWithPassword } from '../src/shared/open';
import { isBackupFileName } from '../src/shared/folder';

// Fixtures were written by the app's own backup code (scripts/generate-fixtures.app-test.ts).
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const PASSWORD = 'correct horse battery staple';

async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'ok';
  } catch (error) {
    return error instanceof BackupError ? error.code : String(error);
  }
}

describe('backup files written by the app', () => {
  it.each([
    'manual-v1.svbackup',
    'manual-v2-argon2id.svbackup',
    'SecretVault-auto-2026-12-01-1000.svbackup',
  ])('opens %s with the backup password', async (name) => {
    const opened = await openWithPassword(fixture(name), PASSWORD);
    expect(opened.payload.appVersion).toBe('1.1.0');
    expect(opened.payload.entries).toHaveLength(6);
    const github = opened.payload.entries.find((e) => e.id === 'secret_github');
    expect(github?.secret).toBe('gh-pässwörd-🔑');
    expect(github?.totp).toContain('JBSWY3DPEHPK3PXP');
  });

  it('rejects a wrong password', async () => {
    expect(await code(decryptBackup(fixture('manual-v1.svbackup'), 'wrong password!'))).toBe('wrong-password');
    expect(await code(decryptBackup(fixture('other-password-v1.svbackup'), PASSWORD))).toBe('wrong-password');
  });

  it('opens a newer automatic backup with the key already derived (same salt)', async () => {
    const first = await openWithPassword(fixture('SecretVault-auto-2026-12-01-1000.svbackup'), PASSWORD);
    const second = await openWithKey(fixture('SecretVault-auto-2026-12-02-1000.svbackup'), first.key, first.kdfId);
    expect(second?.payload.entries).toHaveLength(2);
    // A file with another salt needs the password again.
    expect(await openWithKey(fixture('manual-v1.svbackup'), first.key, first.kdfId)).toBeNull();
  });

  it('gives each salt its own key id', () => {
    const a = kdfId(parseBackupFile(fixture('SecretVault-auto-2026-12-01-1000.svbackup')));
    const b = kdfId(parseBackupFile(fixture('SecretVault-auto-2026-12-02-1000.svbackup')));
    const c = kdfId(parseBackupFile(fixture('manual-v1.svbackup')));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('opens files from app versions that wrote the encrypted bytes as an object', async () => {
    const file = JSON.parse(fixture('manual-v1.svbackup'));
    file.data = JSON.parse(JSON.stringify(base64ToBytes(file.data)));
    const opened = await openWithPassword(JSON.stringify(file, null, 2), PASSWORD);
    expect(opened.payload.entries).toHaveLength(6);
    expect(await code(decryptBackup(JSON.stringify(file), 'wrong password!'))).toBe('wrong-password');
    for (const data of [{}, [1], null, { ...file.data, 0: 256 }, { ...file.data, x: 1 }]) {
      expect(await code(decryptBackup(JSON.stringify({ ...file, data }), PASSWORD))).toBe('invalid-format');
    }
  });

  it('treats tampered data as a wrong password (GCM tag check)', async () => {
    const file = JSON.parse(fixture('manual-v1.svbackup'));
    const data = base64ToBytes(file.data);
    data[0] = (data[0] ?? 0) ^ 1;
    file.data = bytesToBase64(data);
    expect(await code(decryptBackup(JSON.stringify(file), PASSWORD))).toBe('wrong-password');
    const aad = JSON.parse(fixture('manual-v1.svbackup'));
    aad.cipher.aad = 'secret-vault-backup:v2';
    expect(await code(decryptBackup(JSON.stringify(aad), PASSWORD))).toBe('wrong-password');
  });

  it('validates the envelope like the app', async () => {
    const good = JSON.parse(fixture('manual-v1.svbackup'));
    const variant = (patch: (f: any) => void) => {
      const f = structuredClone(good);
      patch(f);
      return JSON.stringify(f);
    };
    expect(await code(decryptBackup('not json', PASSWORD))).toBe('invalid-format');
    expect(await code(decryptBackup('{"format":"other"}', PASSWORD))).toBe('invalid-format');
    expect(await code(decryptBackup(variant((f) => (f.version = 3)), PASSWORD))).toBe('unsupported-version');
    expect(await code(decryptBackup(variant((f) => (f.kdf.iterations = 1000)), PASSWORD))).toBe('invalid-format');
    expect(await code(decryptBackup(variant((f) => (f.cipher.iv = 'AAAA')), PASSWORD))).toBe('invalid-format');
    expect(await code(decryptBackup(variant((f) => (f.cipher.name = 'AES-128-CBC')), PASSWORD))).toBe('invalid-format');
    expect(await code(decryptBackup(variant((f) => (f.kdf.name = 'Argon2id')), PASSWORD))).toBe('invalid-format');
  });
});

describe('base64', () => {
  it('round-trips every length', () => {
    for (let n = 0; n < 40; n += 1) {
      const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
      expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
      expect(bytesToBase64(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    }
  });
  it('rejects malformed input', () => {
    expect(() => base64ToBytes('abc')).toThrow();
    expect(() => base64ToBytes('ab$=')).toThrow();
  });
});

describe('backup folder file names', () => {
  it('accepts automatic backups and manual exports only', () => {
    expect(isBackupFileName('SecretVault-auto-2026-12-07-0930.svbackup')).toBe(true);
    expect(isBackupFileName('secret-vault-2026-12-07.svbackup')).toBe(true);
    expect(isBackupFileName('secret-vault-2026-12-07 (1).svbackup')).toBe(true);
    expect(isBackupFileName('passwords.csv')).toBe(false);
    expect(isBackupFileName('SecretVault-auto-2026-12-07-0930.svbackup.tmp')).toBe(false);
  });
});
