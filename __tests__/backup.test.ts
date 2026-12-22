const mockNativeDerive = jest.fn();
jest.mock('../modules/vault-autofill', () => ({
  deriveKeyPbkdf2Native: (...a: unknown[]) => mockNativeDerive(...a),
  deriveKeyArgon2idNative: async () => null,
}));

jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

import nodeCrypto from 'crypto';
import {
  BackupError,
  backupFileName,
  base64ToBytes,
  buildBackupPayload,
  bytesToBase64,
  decryptBackup,
  deriveBackupKey,
  encryptBackup,
  parseBackupFile,
  parseBackupPayload,
  planBackupMerge,
} from '../src/backup';

const ITER = 100_000;
const entry = (id: string, label: string) => ({
  summary: {
    id,
    label,
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastViewedAt: '2026-02-01T00:00:00.000Z',
  },
  secret: `secret-${id}`,
  secretFields: [{ key: 'cvv', label: 'CVV', value: '123' }],
  totp: 'otpauth://totp/x?secret=JBSWY3DPEHPK3PXP',
  history: [{ value: 'old', replacedAt: '2026-01-02T00:00:00.000Z' }],
});

describe('backup crypto', () => {
  beforeEach(() => {
    mockNativeDerive.mockReset();
    // Fast path for most tests; the JS fallback is exercised explicitly below.
    mockNativeDerive.mockImplementation(
      async (password: string, saltB64: string, iterations: number) =>
        nodeCrypto
          .pbkdf2Sync(password, Buffer.from(saltB64, 'base64'), iterations, 32, 'sha256')
          .toString('base64'),
    );
  });

  it('round trips (pure-JS key derivation) and produces a self-describing file', async () => {
    mockNativeDerive.mockResolvedValue(null);
    const plaintext = JSON.stringify(buildBackupPayload([entry('a', 'A')], '1.0.0'));
    const text = await encryptBackup(plaintext, 'correct horse battery', ITER);
    const file = JSON.parse(text);
    expect(file).toMatchObject({
      format: 'secret-vault-backup',
      version: 1,
      kdf: { name: 'PBKDF2-SHA256', iterations: ITER },
      cipher: { name: 'AES-256-GCM', aad: 'secret-vault-backup:v1' },
    });
    expect(base64ToBytes(file.kdf.salt)).toHaveLength(16);
    expect(base64ToBytes(file.cipher.iv)).toHaveLength(12);
    expect(text).not.toContain('secret-a');
    expect(await decryptBackup(text, 'correct horse battery')).toBe(plaintext);

    // Independent decrypt with plain Node crypto proves portability.
    const key = nodeCrypto.pbkdf2Sync('correct horse battery', base64ToBytes(file.kdf.salt), ITER, 32, 'sha256');
    const d = nodeCrypto.createDecipheriv('aes-256-gcm', key, base64ToBytes(file.cipher.iv));
    d.setAAD(Buffer.from('secret-vault-backup:v1'));
    d.setAuthTag(Buffer.from(base64ToBytes(file.cipher.tag)));
    const out = Buffer.concat([d.update(Buffer.from(base64ToBytes(file.data))), d.final()]).toString();
    expect(out).toBe(plaintext);
  }, 60_000);

  it('rejects a wrong password', async () => {
    const text = await encryptBackup('hello', 'password-one-1', ITER);
    await expect(decryptBackup(text, 'password-two-2')).rejects.toMatchObject({
      code: 'wrong-password',
    });
  });

  it('rejects tampered data and tag', async () => {
    const text = await encryptBackup('hello world', 'password-one-1', ITER);
    const file = JSON.parse(text);
    const data = base64ToBytes(file.data);
    data[0] ^= 1;
    await expect(
      decryptBackup(JSON.stringify({ ...file, data: bytesToBase64(data) }), 'password-one-1'),
    ).rejects.toBeInstanceOf(BackupError);
    const tag = base64ToBytes(file.cipher.tag);
    tag[0] ^= 1;
    await expect(
      decryptBackup(
        JSON.stringify({ ...file, cipher: { ...file.cipher, tag: bytesToBase64(tag) } }),
        'password-one-1',
      ),
    ).rejects.toMatchObject({ code: 'wrong-password' });
  });

  describe('files from versions that wrote the encrypted bytes as an object', () => {
    /** What JSON.stringify makes of a Uint8Array: how every backup was written until Dec 2026. */
    const legacy = (text: string) => {
      const file = JSON.parse(text);
      return { ...file, data: JSON.parse(JSON.stringify(base64ToBytes(file.data))) };
    };

    it('opens them, v1 and v2', async () => {
      const plaintext = JSON.stringify(buildBackupPayload([entry('a', 'Pässwörd 🔑')], '1.0.0'));
      const v1 = legacy(await encryptBackup(plaintext, 'password-one-1', ITER));
      expect(v1.data['0']).toEqual(expect.any(Number));
      expect(await decryptBackup(JSON.stringify(v1, null, 2), 'password-one-1')).toBe(plaintext);
      const v2 = legacy(
        await encryptBackup(plaintext, 'password-one-1', { kdf: 'argon2id', argon2: { t: 1, m: 1024, p: 1 } }),
      );
      expect(await decryptBackup(JSON.stringify(v2), 'password-one-1')).toBe(plaintext);
    });

    it('still checks the password and refuses anything that isn’t bytes', async () => {
      const file = legacy(await encryptBackup('{"entries":[]}', 'password-one-1', ITER));
      await expect(decryptBackup(JSON.stringify(file), 'password-two-2')).rejects.toMatchObject({ code: 'wrong-password' });
      const { 1: _gap, ...withGap } = file.data;
      for (const data of [{}, [1, 2], null, 7, withGap, { ...file.data, 0: 256 }, { ...file.data, 0: 'a' }, { ...file.data, x: 1 }]) {
        expect(() => parseBackupFile(JSON.stringify({ ...file, data }))).toThrow(
          expect.objectContaining({ code: 'invalid-format' }),
        );
      }
    });
  });

  it('writes the encrypted data as base64 text', async () => {
    const file = JSON.parse(await encryptBackup('{"entries":[]}', 'password-one-1', ITER));
    expect(typeof file.data).toBe('string');
    expect(base64ToBytes(file.data)).toHaveLength('{"entries":[]}'.length);
  });

  it('makes no backup when the new file doesn’t open again', async () => {
    const { AESSealedData } = require('expo-crypto');
    const spy = jest.spyOn(AESSealedData.prototype, 'ciphertext').mockResolvedValueOnce(new Uint8Array(14));
    await expect(encryptBackup('{"entries":[]}', 'password-one-1', ITER)).rejects.toThrow();
    spy.mockResolvedValueOnce('not bytes');
    await expect(encryptBackup('{"entries":[]}', 'password-one-1', ITER)).rejects.toThrow('Unexpected ciphertext type');
    spy.mockRestore();
  });

  it('tells an empty or cut-off file from a foreign one and from a wrong password', async () => {
    const text = await encryptBackup('{"entries":[]}', 'password-one-1', ITER);
    const code = (value: string) =>
      decryptBackup(value, 'password-one-1').then(
        () => 'opened',
        (error: BackupError) => error.code,
      );
    expect(await code('')).toBe('empty-file');
    expect(await code(' \n')).toBe('empty-file');
    for (const length of [text.length - 1, text.length - 40, 200, 60]) {
      expect(await code(text.slice(0, length))).toBe('incomplete-file');
    }
    expect(await code('{"format":"other","data":"abc')).toBe('invalid-format');
    expect(await code('name,url,username')).toBe('invalid-format');
    expect(await code(text)).toBe('opened');
  });

  it('a failure before the password is tried is not reported as a wrong password', async () => {
    const text = await encryptBackup('{"entries":[]}', 'password-one-1', ITER);
    const { AESSealedData } = require('expo-crypto');
    const spy = jest.spyOn(AESSealedData, 'fromParts').mockImplementationOnce(() => {
      throw new TypeError('conversion failed');
    });
    await expect(decryptBackup(text, 'password-one-1')).rejects.toMatchObject({ code: 'cannot-open' });
    spy.mockRestore();
    expect(await decryptBackup(text, 'password-one-1')).toBe('{"entries":[]}');
  });

  it('validates format, version and kdf bounds', async () => {
    const file = JSON.parse(await encryptBackup('x', 'password-one-1', ITER));
    expect(() => parseBackupFile('not json')).toThrow(BackupError);
    expect(() => parseBackupFile(JSON.stringify({ ...file, format: 'other' }))).toThrow(
      expect.objectContaining({ code: 'invalid-format' }),
    );
    expect(() => parseBackupFile(JSON.stringify({ ...file, version: 0 }))).toThrow(
      expect.objectContaining({ code: 'unsupported-version' }),
    );
    expect(() => parseBackupFile(JSON.stringify({ ...file, version: 3 }))).toThrow(
      expect.objectContaining({ code: 'unsupported-version' }),
    );
    expect(() => parseBackupFile(JSON.stringify({ ...file, version: 2 }))).toThrow(
      expect.objectContaining({ code: 'invalid-format' }),
    );
    for (const iterations of [99_999, 5_000_001]) {
      expect(() =>
        parseBackupFile(JSON.stringify({ ...file, kdf: { ...file.kdf, iterations } })),
      ).toThrow(expect.objectContaining({ code: 'invalid-format' }));
    }
  });

  it('native and JS key derivation agree (RFC 7914 style PBKDF2 vector)', async () => {
    const salt = new Uint8Array(16).map((_, i) => i);
    const expected = nodeCrypto.pbkdf2Sync('pässword', salt, ITER, 32, 'sha256');
    mockNativeDerive.mockResolvedValue(expected.toString('base64'));
    const viaNative = await deriveBackupKey('pässword', salt, ITER);
    mockNativeDerive.mockReset();
    mockNativeDerive.mockResolvedValue(null);
    const viaJs = await deriveBackupKey('pässword', salt, ITER);
    expect(Buffer.from(viaNative).equals(expected)).toBe(true);
    expect(Buffer.from(viaJs).equals(expected)).toBe(true);
    expect(mockNativeDerive).toHaveBeenCalledWith('pässword', bytesToBase64(salt), ITER);
  }, 60_000);
});

describe('backup payload and merge', () => {
  it('strips activity timestamps and names the file by date', () => {
    const payload = buildBackupPayload([entry('a', 'A')], '1.2.3', new Date('2026-03-04T10:00:00Z'));
    expect(payload.entries[0].summary).not.toHaveProperty('lastViewedAt');
    expect(payload.appVersion).toBe('1.2.3');
    expect(backupFileName(new Date('2026-03-04T10:00:00Z'))).toBe('secret-vault-2026-03-04.svbackup');
  });

  it('leaves the device-local "New" marker out of backups', () => {
    const e = entry('a', 'A');
    const payload = buildBackupPayload([{ ...e, summary: { ...e.summary, needsReview: true } }], '1.0.0');
    expect(payload.entries[0].summary).not.toHaveProperty('needsReview');
  });

  it('parses payloads and rejects malformed entries', () => {
    const json = JSON.stringify(buildBackupPayload([entry('a', 'A')], '1'));
    expect(parseBackupPayload(json)?.entries[0].secret).toBe('secret-a');
    expect(parseBackupPayload('{"entries":[{"summary":{}}]}')).toBeNull();
    expect(parseBackupPayload('nope')).toBeNull();
  });

  it('drops malformed known fields and rejects unsafe ids from foreign files', () => {
    const entry = (summary: Record<string, unknown>) =>
      JSON.stringify({
        entries: [
          {
            summary: {
              id: 'secret_1',
              label: 'A',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              ...summary,
            },
            secret: 's',
          },
        ],
      });
    const parsed = parseBackupPayload(
      entry({ websites: 'github.com', kind: 'constructor', futureField: 7, tags: ['x', 3] }),
    );
    const summary = parsed!.entries[0].summary as unknown as Record<string, unknown>;
    expect(summary.websites).toBeUndefined();
    expect(summary.kind).toBeUndefined();
    expect(summary.tags).toEqual(['x']);
    expect(summary.futureField).toBe(7);
    // Code-only is kept only together with a 2FA key.
    const codeOnly = (extra: Record<string, unknown>) =>
      (parseBackupPayload(entry(extra))!.entries[0].summary as unknown as Record<string, unknown>).codeOnly;
    expect(codeOnly({ hasTotp: true, codeOnly: true })).toBe(true);
    expect(codeOnly({ codeOnly: true })).toBeUndefined();
    expect(codeOnly({ hasTotp: true, codeOnly: 'yes' })).toBeUndefined();
    expect(parseBackupPayload(entry({ id: 'a/b' }))).toBeNull();
    expect(parseBackupPayload(entry({ id: '' }))).toBeNull();
  });

  it('leaves out a damaged entry and counts it instead of refusing the whole file', () => {
    const parsed = parseBackupPayload(
      JSON.stringify({ entries: [entry('a', 'A'), { ...entry('b', 'B'), secret: 7 }, null, entry('c', 'C')] }),
    );
    expect(parsed?.entries.map((e) => e.summary.id)).toEqual(['a', 'c']);
    expect(parsed?.damagedEntries).toBe(2);
    expect(parseBackupPayload(JSON.stringify({ entries: [entry('a', 'A')] }))).not.toHaveProperty('damagedEntries');
    expect(parseBackupPayload('{"entries":[]}')?.entries).toEqual([]);
  });

  it('skips existing ids and renames label collisions', () => {
    const incoming = [entry('a', 'Mail'), entry('b', 'mail'), entry('c', 'Other'), entry('d', 'Other')];
    const plan = planBackupMerge(
      [
        { id: 'a', label: 'Mail (old)' },
        { id: 'x', label: 'Mail' },
      ],
      incoming,
    );
    expect(plan.skippedExisting).toBe(1);
    expect(plan.renamed).toBe(2);
    expect(plan.toWrite.map((e) => e.summary.label)).toEqual([
      'mail (imported)',
      'Other',
      'Other (imported)',
    ]);
  });
});
