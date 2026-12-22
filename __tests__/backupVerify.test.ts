import mockNodeCrypto from 'crypto';

jest.mock('../modules/vault-autofill', () => ({
  deriveKeyPbkdf2Native: async (password: string, saltB64: string, iterations: number) =>
    mockNodeCrypto
      .pbkdf2Sync(password, Buffer.from(saltB64, 'base64'), iterations, 32, 'sha256')
      .toString('base64'),
}));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));

import {
  bytesToBase64,
  buildBackupPayload,
  createBackupKeyMaterial,
  encryptBackup,
} from '../src/backup';
import { checkBackupPassword, constantTimeEqual, verifyBackupText } from '../src/backup/verify';
import {
  backupStale,
  passwordReminderDue,
  PASSWORD_REMINDER_INTERVAL_MS,
  reminderBaseline,
  STALE_BACKUP_MS,
} from '../src/vault/backupReminder';
import type { AutoBackupStatus } from '../src/types';

const ITER = 100_000;
const DAY = 24 * 60 * 60 * 1000;

describe('constantTimeEqual', () => {
  it('compares bytes and lengths', () => {
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true);
    expect(constantTimeEqual(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1, 2, 0]))).toBe(false);
    expect(constantTimeEqual(new Uint8Array([]), new Uint8Array([]))).toBe(true);
  });
});

describe('checkBackupPassword', () => {
  it('accepts the right password and rejects others', async () => {
    const m = await createBackupKeyMaterial('correct horse battery', ITER);
    const record = {
      key: bytesToBase64(m.key),
      salt: bytesToBase64(m.salt),
      iterations: m.iterations,
    };
    expect(await checkBackupPassword('correct horse battery', record)).toBe(true);
    expect(await checkBackupPassword('correct horse batterz', record)).toBe(false);
  });
});

const entry = (id: string) => ({
  summary: {
    id,
    label: id,
    tags: [],
    pinned: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  secret: 's',
  secretFields: [],
  totp: null,
  history: [],
});

describe('verifyBackupText', () => {
  it('reads a valid file', async () => {
    const payload = buildBackupPayload([entry('a'), entry('b')], '1.0.0', new Date('2026-03-04T00:00:00Z'));
    const text = await encryptBackup(JSON.stringify(payload), 'password-one-1', ITER);
    expect(await verifyBackupText(text, 'password-one-1')).toEqual({
      ok: true,
      entryCount: 2,
      exportedAt: '2026-03-04T00:00:00.000Z',
      version: 1,
      kdf: 'PBKDF2-SHA256',
    });
  });

  it('reports a wrong password', async () => {
    const text = await encryptBackup('{"entries":[]}', 'password-one-1', ITER);
    expect(await verifyBackupText(text, 'password-two-2')).toEqual({ ok: false, reason: 'wrong-password' });
  });

  it('reports corrupted and foreign files', async () => {
    expect(await verifyBackupText('not json', 'x')).toEqual({ ok: false, reason: 'invalid-format' });
    const text = await encryptBackup('{"entries":[]}', 'password-one-1', ITER);
    const file = JSON.parse(text);
    file.data = file.data.slice(0, -8) + 'AAAAAAAA';
    expect(await verifyBackupText(JSON.stringify(file), 'password-one-1')).toEqual({
      ok: false,
      reason: 'wrong-password',
    });
  });

  it('says an empty or cut-off file is one', async () => {
    const text = await encryptBackup('{"entries":[]}', 'password-one-1', ITER);
    expect(await verifyBackupText('', 'password-one-1')).toEqual({ ok: false, reason: 'empty-file' });
    expect(await verifyBackupText(text.slice(0, -30), 'password-one-1')).toEqual({ ok: false, reason: 'incomplete-file' });
  });

  it('counts damaged entries', async () => {
    const payload = { entries: [entry('a'), { ...entry('b'), secret: null }] };
    const text = await encryptBackup(JSON.stringify(payload), 'password-one-1', ITER);
    expect(await verifyBackupText(text, 'password-one-1')).toEqual({ ok: false, reason: 'damaged', damagedEntries: 1 });
  });

  it('reports a decryptable file with unusable contents', async () => {
    const text = await encryptBackup('{"nope":1}', 'password-one-1', ITER);
    expect(await verifyBackupText(text, 'password-one-1')).toEqual({ ok: false, reason: 'damaged' });
  });
});

const status = (over: Partial<AutoBackupStatus> = {}): AutoBackupStatus => ({
  enabled: true,
  configured: true,
  hasFolder: true,
  hasPassword: true,
  folderLabel: null,
  lastSuccessAt: null,
  lastAttemptAt: null,
  lastError: null,
  dirty: false,
  running: false,
  ready: true,
  ...over,
});

describe('reminder scheduling', () => {
  const now = Date.UTC(2026, 11, 4);
  it('is due after 90 days, not before', () => {
    const t = (days: number) => ({ checkedAt: now - days * DAY, snoozedUntil: 0 });
    expect(passwordReminderDue(status(), t(89), now)).toBe(false);
    expect(passwordReminderDue(status(), t(90), now)).toBe(true);
    expect(PASSWORD_REMINDER_INTERVAL_MS).toBe(90 * DAY);
  });
  it('respects snooze, off state and unknown baseline', () => {
    const old = { checkedAt: now - 100 * DAY, snoozedUntil: now + DAY };
    expect(passwordReminderDue(status(), old, now)).toBe(false);
    expect(passwordReminderDue(status(), { ...old, snoozedUntil: now - 1 }, now)).toBe(true);
    expect(passwordReminderDue(status({ enabled: false }), { ...old, snoozedUntil: 0 }, now)).toBe(false);
    expect(passwordReminderDue(status({ configured: false }), { ...old, snoozedUntil: 0 }, now)).toBe(false);
    expect(passwordReminderDue(status(), { checkedAt: 0, snoozedUntil: 0 }, now)).toBe(false);
    expect(reminderBaseline({ checkedAt: 0, snoozedUntil: 0 }, now)).toBe(now);
    expect(reminderBaseline({ checkedAt: 5, snoozedUntil: 0 }, now)).toBe(5);
  });
  it('flags stale backups only with unsaved changes', () => {
    const old = new Date(now - 8 * DAY).toISOString();
    expect(backupStale(status({ dirty: true, lastSuccessAt: old }), now)).toBe(true);
    expect(backupStale(status({ dirty: false, lastSuccessAt: old }), now)).toBe(false);
    expect(backupStale(status({ dirty: true, lastSuccessAt: new Date(now - DAY).toISOString() }), now)).toBe(false);
    expect(backupStale(status({ dirty: true, lastSuccessAt: null }), now)).toBe(false);
    expect(backupStale(status({ enabled: false, dirty: true, lastSuccessAt: old }), now)).toBe(false);
    expect(STALE_BACKUP_MS).toBe(7 * DAY);
  });
});
