import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BackupError, CHANGES_FILE_FORMAT, decryptWithKey, encryptChangesFile, kdfId, parseBackupFile } from '../src/shared/backup';
import {
  applyChanges,
  normalizeWebsites,
  orphanedChanges,
  parseChangesPayload,
  recordEdit,
  validateLogin,
  withoutHandled,
  type Change,
  type LoginFields,
} from '../src/shared/changes';
import { openWithPassword } from '../src/shared/open';
import type { VaultEntry } from '../src/shared/vault';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const PASSWORD = 'correct horse battery staple';

const login = (fields: Partial<LoginFields> = {}): LoginFields => ({
  label: 'GitHub',
  username: 'octo',
  password: 'pw-1',
  websites: ['github.com'],
  notes: '',
  ...fields,
});

async function vault() {
  return openWithPassword(fixture('manual-v1.svbackup'), PASSWORD);
}

describe('recordEdit and applyChanges', () => {
  it('creates a login and shows it on top of the backup', async () => {
    const { payload } = await vault();
    const log = recordEdit([], null, login({ label: '  New  site ', websites: normalizeWebsites('https://www.Example.com/login, example.com') }), {
      change: 'chg_1',
      entry: 'secret_new',
    });
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ op: 'create', entryId: 'secret_new', fields: { label: 'New site', websites: ['example.com'] } });
    const shown = applyChanges(payload.entries, log);
    expect(shown).toHaveLength(payload.entries.length + 1);
    expect(shown.find((e) => e.id === 'secret_new')).toMatchObject({ kind: 'login', secret: 'pw-1', pending: true });
  });

  it('records only changed fields, against the shown updatedAt, and chains edits', async () => {
    const { payload } = await vault();
    const github = payload.entries.find((e) => e.id === 'secret_github') as VaultEntry;
    const first = recordEdit(
      [],
      github,
      { label: github.label, username: github.username ?? '', password: 'new-pw', websites: ['github.com'], notes: github.notes ?? '' },
      { change: 'chg_a', entry: github.id },
      new Date('2026-12-12T10:00:00Z'),
    );
    expect(first).toHaveLength(1);
    const change = first[0] as Extract<Change, { op: 'update' }>;
    expect(change.set).toEqual({ password: 'new-pw' });
    expect(change.baseUpdatedAt).toBe(github.updatedAt);

    const shown = applyChanges(payload.entries, first).find((e) => e.id === github.id) as VaultEntry;
    expect(shown.secret).toBe('new-pw');
    expect(shown.updatedAt).toBe('2026-12-12T10:00:00.000Z');
    expect(shown.passwordChangedAt).toBe('2026-12-12T10:00:00.000Z');

    // A second edit is based on the first one's time, so the app can chain them.
    const second = recordEdit(first, shown, { label: 'GitHub (work)', username: shown.username ?? '', password: 'new-pw', websites: ['github.com'], notes: shown.notes ?? '' }, { change: 'chg_b', entry: github.id });
    expect(second).toHaveLength(2);
    expect(second[1]).toMatchObject({ op: 'update', baseUpdatedAt: '2026-12-12T10:00:00.000Z', set: { label: 'GitHub (work)' } });

    // Nothing changed: no new change.
    expect(recordEdit(first, shown, { label: shown.label, username: shown.username ?? '', password: 'new-pw', websites: ['github.com'], notes: shown.notes ?? '' }, { change: 'x', entry: 'y' })).toHaveLength(1);
  });

  it('keeps app ids when the websites are edited', async () => {
    const { payload } = await vault();
    const insta = payload.entries.find((e) => e.id === 'secret_insta') as VaultEntry;
    const log = recordEdit([], insta, { label: insta.label, username: insta.username ?? '', password: insta.secret, websites: ['instagram.com', 'facebook.com'], notes: insta.notes ?? '' }, { change: 'c', entry: insta.id });
    const shown = applyChanges(payload.entries, log).find((e) => e.id === insta.id) as VaultEntry;
    expect(shown.websites).toContain('com.instagram.android');
    expect(shown.websites).toContain('facebook.com');
  });

  it('drops handled changes and spots updates to deleted items', () => {
    const log: Change[] = [
      { id: 'c1', op: 'update', entryId: 'gone', at: 'a', baseUpdatedAt: 'b', set: { password: 'x' } },
      { id: 'c2', op: 'create', entryId: 'n', at: 'a', kind: 'login', fields: login() },
    ];
    expect(withoutHandled(log, ['c2']).map((c) => c.id)).toEqual(['c1']);
    expect(orphanedChanges([], log).map((c) => c.id)).toEqual(['c1']);
  });

  it('normalizes websites in the worker too (raw URLs never reach the log)', () => {
    const log = recordEdit([], null, login({ websites: ['http://127.0.0.1:8765/login', 'https://www.GitHub.com/x', 'com.example.app'] }), {
      change: 'chg_n',
      entry: 'secret_n',
    });
    expect(log[0]).toMatchObject({ op: 'create', fields: { websites: ['127.0.0.1', 'github.com', 'com.example.app'] } });
  });

  it('validates logins like the app editor', () => {
    expect(validateLogin(login({ label: '  ' }))).toMatch(/name/);
    expect(validateLogin(login({ username: '', password: '' }))).toMatch(/username or a password/);
    expect(validateLogin(login())).toBeNull();
  });
});

describe('changes file', () => {
  it('round-trips with the backup key and is refused as a backup', async () => {
    const opened = await vault();
    const log = recordEdit([], null, login(), { change: 'chg_1', entry: 'secret_new' });
    const payload = {
      format: 'secret-vault-changes',
      version: 1,
      createdAt: new Date().toISOString(),
      device: 'abc123',
      deviceName: 'Chrome on Linux',
      baseExportedAt: opened.payload.exportedAt,
      changes: log,
    };
    const text = await encryptChangesFile(JSON.stringify(payload), opened.key, opened.file);
    const file = parseBackupFile(text, CHANGES_FILE_FORMAT);
    // Same KDF section: the app opens it with the same password or stored key.
    expect(kdfId(file)).toBe(opened.kdfId);
    expect(file.cipher.aad).toBe('secret-vault-changes:v1');
    expect(() => parseBackupFile(text)).toThrow(BackupError);
    const parsed = parseChangesPayload(await decryptWithKey(file, opened.key));
    expect(parsed?.changes).toEqual(log);
    // Tampering with the AAD (claiming to be a backup) fails authentication.
    const forged = { ...JSON.parse(text), format: 'secret-vault-backup', cipher: { ...file.cipher, aad: 'secret-vault-backup:v1' } };
    await expect(decryptWithKey(parseBackupFile(JSON.stringify(forged)), opened.key)).rejects.toThrow(BackupError);
  });

  it('parses strictly', () => {
    const base = { format: 'secret-vault-changes', version: 1, createdAt: 'x', device: 'd', changes: [] as unknown[] };
    expect(parseChangesPayload(JSON.stringify(base))).not.toBeNull();
    expect(parseChangesPayload(JSON.stringify({ ...base, version: 2 }))).toBeNull();
    expect(parseChangesPayload(JSON.stringify({ ...base, changes: [{ id: 'bad id', op: 'create', entryId: 'e', at: 'a', kind: 'login', fields: login() }] }))).toBeNull();
    expect(parseChangesPayload(JSON.stringify({ ...base, changes: [{ id: 'c', op: 'delete', entryId: 'e', at: 'a' }] }))).toBeNull();
    expect(parseChangesPayload(JSON.stringify({ ...base, changes: [{ id: 'c', op: 'update', entryId: 'e', at: 'a', baseUpdatedAt: 'b', set: { password: 5 } }] }))).toBeNull();
  });
});
