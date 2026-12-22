jest.mock('../modules/vault-autofill', () => ({
  deriveKeyPbkdf2Native: async () => null,
  deriveKeyArgon2idNative: async () => null,
}));
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));
const mockAsync = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: async (k: string) => mockAsync.get(k) ?? null,
  setItem: async (k: string, v: string) => void mockAsync.set(k, v),
}));

import fs from 'fs';
import path from 'path';
import {
  BackupError,
  CHANGES_FORMAT,
  base64ToBytes,
  decryptBackup,
  decryptWithKeyMaterial,
  deriveBackupKey,
  encryptBackupWithKey,
  parseBackupFile,
} from '../src/backup/backupCrypto';
import { buildBackupPayload } from '../src/backup/backupData';
import {
  CHANGES_FILE_NAME,
  mergeUpdate,
  parseChangesPayload,
  planChanges,
  uniqueLabel,
  willApply,
  type BrowserChange,
} from '../src/backup/changesData';
import { addHandledChangeIds, loadHandledChangeIds } from '../src/storage/handledChangesStorage';
import type { SecretSummary } from '../src/types';

// Written by the extension's own code (extension/scripts/generate-changes-fixture.ext-test.ts)
// from an automatic backup made with this password at 100k iterations.
const PASSWORD = 'correct horse battery staple';
const FIXTURE = 'SecretVault-changes-fixture01.svchanges';
const text = fs.readFileSync(path.join(__dirname, 'fixtures', FIXTURE), 'utf8');
const T = '2026-12-01T10:00:00.000Z';

const github: SecretSummary = {
  id: 'secret_github',
  label: 'GitHub',
  kind: 'login',
  username: 'octo@example.com',
  websites: ['github.com'],
  tags: [],
  pinned: false,
  createdAt: T,
  updatedAt: T,
};

async function openFixture() {
  const plain = await decryptBackup(text, PASSWORD, CHANGES_FORMAT);
  const payload = parseChangesPayload(plain);
  if (!payload) throw new Error('fixture did not parse');
  return payload;
}

describe('changes file from the extension', () => {
  it('has the extension’s file name', () => {
    expect(CHANGES_FILE_NAME.test(FIXTURE)).toBe(true);
    expect(CHANGES_FILE_NAME.test('SecretVault-changes-fixture01 (1).svchanges')).toBe(true);
    expect(CHANGES_FILE_NAME.test('SecretVault-changes-../x.svchanges')).toBe(false);
    expect(CHANGES_FILE_NAME.test('SecretVault-auto-2026-12-01-1000.svbackup')).toBe(false);
  });

  it('opens with the backup password', async () => {
    const payload = await openFixture();
    expect(payload.deviceName).toBe('Chrome on Linux');
    expect(payload.changes.map((c) => c.id)).toEqual(['chg_create', 'chg_gh1', 'chg_gh2']);
  });

  it('opens with the automatic-backup key material (same salt and iterations)', async () => {
    const file = parseBackupFile(text, CHANGES_FORMAT);
    if (file.version !== 1) throw new Error('expected v1');
    const salt = base64ToBytes(file.kdf.salt);
    const key = await deriveBackupKey(PASSWORD, salt, file.kdf.iterations);
    const plain = await decryptWithKeyMaterial(text, { key, salt, iterations: file.kdf.iterations }, CHANGES_FORMAT);
    expect(parseChangesPayload(plain ?? '')?.changes).toHaveLength(3);
    // A key made with another salt isn't tried: the user is asked for the password instead.
    const other = { key, salt: new Uint8Array(16), iterations: file.kdf.iterations };
    await expect(decryptWithKeyMaterial(text, other, CHANGES_FORMAT)).resolves.toBeNull();
  });

  it('is refused as a backup, and a backup is refused as a changes file', async () => {
    expect(() => parseBackupFile(text)).toThrow(BackupError);
    const salt = new Uint8Array(16).fill(7);
    const key = await deriveBackupKey(PASSWORD, salt, 100_000);
    const backup = await encryptBackupWithKey(JSON.stringify(buildBackupPayload([], '1.0.0')), { key, salt, iterations: 100_000 });
    expect(() => parseBackupFile(backup, CHANGES_FORMAT)).toThrow(BackupError);
    // Relabelling a changes file as a backup breaks the AAD.
    const forged = JSON.parse(text);
    forged.format = 'secret-vault-backup';
    forged.cipher.aad = 'secret-vault-backup:v1';
    await expect(decryptBackup(JSON.stringify(forged), PASSWORD)).rejects.toThrow(BackupError);
  });

  it('rejects a wrong password', async () => {
    await expect(decryptBackup(text, 'not the password', CHANGES_FORMAT)).rejects.toThrow(BackupError);
  });
});

describe('planChanges', () => {
  it('chains browser edits of the same login and creates new ones', async () => {
    const { changes } = await openFixture();
    const plan = planChanges([github], changes, new Set());
    expect(plan.map((p) => [p.changeId, p.op, p.status])).toEqual([
      ['chg_create', 'create', 'ready'],
      ['chg_gh1', 'update', 'ready'],
      ['chg_gh2', 'update', 'ready'],
    ]);
    expect(plan[0].label).toBe('Netflix');
    expect(plan[2]).toMatchObject({ label: 'GitHub (work)', previousLabel: 'GitHub' });
    expect(plan[1].fields).toEqual(['password']);
  });

  it('flags a conflict when the phone changed the login, and chains after an included conflict', async () => {
    const { changes } = await openFixture();
    const edited = { ...github, updatedAt: '2026-12-03T00:00:00.000Z' };
    const plan = planChanges([edited], changes, new Set());
    expect(plan.map((p) => p.status)).toEqual(['ready', 'conflict', 'conflict']);
    expect(plan.filter((p) => willApply(p, new Set())).map((p) => p.changeId)).toEqual(['chg_create']);

    const include = new Set(['chg_gh1']);
    const replanned = planChanges([edited], changes, new Set(), include);
    expect(replanned.map((p) => p.status)).toEqual(['ready', 'conflict', 'ready']);
    expect(replanned.filter((p) => willApply(p, include)).map((p) => p.changeId)).toEqual([
      'chg_create',
      'chg_gh1',
      'chg_gh2',
    ]);
  });

  it('skips handled changes and reports missing, non-login and existing items', async () => {
    const { changes } = await openFixture();
    expect(planChanges([github], changes, new Set(['chg_create', 'chg_gh1'])).map((p) => p.changeId)).toEqual([
      'chg_gh2',
    ]);
    expect(planChanges([], changes, new Set()).map((p) => p.status)).toEqual(['ready', 'missing', 'missing']);
    const note = { ...github, kind: 'note' as const };
    expect(planChanges([note], changes, new Set()).map((p) => p.status)).toEqual(['ready', 'not-login', 'not-login']);
    const netflix = { ...github, id: 'secret_netflix', label: 'Netflix' };
    expect(planChanges([github, netflix], changes, new Set())[0].status).toBe('exists');
  });
});

describe('mergeUpdate', () => {
  const change = (set: Extract<BrowserChange, { op: 'update' }>['set']): Extract<BrowserChange, { op: 'update' }> => ({
    id: 'chg_x',
    op: 'update',
    entryId: github.id,
    at: '2026-12-05T09:01:00.000Z',
    baseUpdatedAt: T,
    set,
  });
  const NOW = '2026-12-06T00:00:00.000Z';

  it('moves the old password to history and stamps the change time', () => {
    const r = mergeUpdate(github, 'old', [], change({ password: 'new' }), NOW);
    expect(r.secret).toBe('new');
    expect(r.history).toEqual([{ value: 'old', replacedAt: NOW }]);
    expect(r.summary).toMatchObject({ updatedAt: '2026-12-05T09:01:00.000Z', passwordChangedAt: '2026-12-05T09:01:00.000Z', historyCount: 1 });
  });

  it('leaves the password and history alone when it is unchanged', () => {
    const r = mergeUpdate(github, 'same', [{ value: 'x', replacedAt: T }], change({ password: 'same', username: ' me ' }), NOW);
    expect(r.secret).toBe('same');
    expect(r.history).toHaveLength(1);
    expect(r.summary.passwordChangedAt).toBeUndefined();
    expect(r.summary.username).toBe('me');
  });

  it('caps history at 10, normalizes websites and gives a code-only login its password', () => {
    const history = Array.from({ length: 10 }, (_, i) => ({ value: `v${i}`, replacedAt: T }));
    const codeOnly = { ...github, codeOnly: true, hasTotp: true };
    const r = mergeUpdate(codeOnly, '', history, change({ password: 'pw', websites: ['https://www.Example.com/login'] }), NOW);
    expect(r.history).toHaveLength(10);
    expect(r.history[0].value).toBe('v0');
    expect(r.summary.codeOnly).toBeUndefined();
    expect(r.summary.websites).toEqual(['example.com']);
    const withHistory = mergeUpdate(github, 'old', history, change({ password: 'pw' }), NOW);
    expect(withHistory.history).toHaveLength(10);
    expect(withHistory.history[0].value).toBe('old');
  });

  it('keeps the name when the new one is blank', () => {
    expect(mergeUpdate(github, 's', [], change({ label: '   ' }), NOW).summary.label).toBe('GitHub');
  });
});

describe('uniqueLabel', () => {
  it('adds (Chrome) suffixes', () => {
    expect(uniqueLabel('Netflix', ['GitHub'])).toBe('Netflix');
    expect(uniqueLabel('GitHub', ['github'])).toBe('GitHub (Chrome)');
    expect(uniqueLabel('GitHub', ['GitHub', 'GitHub (Chrome)'])).toBe('GitHub (Chrome 2)');
    expect(uniqueLabel('  ', [])).toBe('Login');
  });

  it('ignores the entry’s own name when renaming it', () => {
    expect(uniqueLabel('GitHub', ['GitHub', 'Other'], 'a', ['a', 'b'])).toBe('GitHub');
  });
});

describe('handled change ids in backups', () => {
  it('are written only when there are some', () => {
    expect(buildBackupPayload([], '1.0.0')).not.toHaveProperty('handledChanges');
    const p = buildBackupPayload([], '1.0.0', new Date(T), ['chg_1', 'chg_2']);
    expect(p.handledChanges).toEqual(['chg_1', 'chg_2']);
  });
});

describe('handled change ids storage', () => {
  beforeEach(() => mockAsync.clear());
  const DAY = 24 * 60 * 60 * 1000;

  it('keeps unique, valid ids newest first and forgets them after 180 days', async () => {
    await addHandledChangeIds(['chg_a', 'bad id', 'chg_b'], 1000);
    await addHandledChangeIds(['chg_a', 'chg_c'], 2000);
    expect(await loadHandledChangeIds(3000)).toEqual(['chg_c', 'chg_a', 'chg_b']);
    expect(await loadHandledChangeIds(1000 + 181 * DAY)).toEqual([]);
  });

  it('survives damaged storage', async () => {
    mockAsync.set('local-secret-vault.handledChanges', '{not json');
    expect(await loadHandledChangeIds()).toEqual([]);
    await addHandledChangeIds(['chg_a']);
    expect(await loadHandledChangeIds()).toEqual(['chg_a']);
  });
});
