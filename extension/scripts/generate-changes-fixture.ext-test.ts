/**
 * Writes the app's __tests__/fixtures/*.svchanges with the EXTENSION's own code, so the
 * app's tests prove it opens the changes files the extension really writes. Run from here:
 *
 *   cp scripts/generate-changes-fixture.ext-test.ts test/zz-changes-fixture.test.ts
 *   npx vitest run test/zz-changes-fixture.test.ts
 *   rm test/zz-changes-fixture.test.ts
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { it } from 'vitest';
import { encryptChangesFile } from '../src/shared/backup';
import { CHANGES_FORMAT, CHANGES_VERSION, recordEdit, type ChangesPayload } from '../src/shared/changes';
import { openWithPassword } from '../src/shared/open';

const OUT = resolve(__dirname, '../../__tests__/fixtures');
const PASSWORD = 'correct horse battery staple';

it('writes the changes fixtures', async () => {
  // An automatic backup (stored key material), like the one the extension loads from the folder.
  const opened = await openWithPassword(
    readFileSync(join(__dirname, 'fixtures', 'SecretVault-auto-2026-12-01-1000.svbackup'), 'utf8'),
    PASSWORD,
  );
  const github = opened.payload.entries.find((e) => e.id === 'secret_github');
  if (!github) throw new Error('fixture changed');
  const base = {
    label: github.label,
    username: github.username ?? '',
    password: github.secret,
    websites: github.websites,
    notes: github.notes ?? '',
  };
  let log = recordEdit([], null, {
    label: 'Netflix',
    username: 'me@example.com',
    password: 'n3tfl1x-pw',
    websites: ['netflix.com'],
    notes: '',
  }, { change: 'chg_create', entry: 'secret_netflix' }, new Date('2026-12-05T09:00:00.000Z'));
  log = recordEdit(log, github, { ...base, password: 'gh-new-1' }, { change: 'chg_gh1', entry: github.id }, new Date('2026-12-05T09:01:00.000Z'));
  // A second edit before the phone caught up: chains onto the first.
  const afterFirst = { ...github, secret: 'gh-new-1', updatedAt: '2026-12-05T09:01:00.000Z' };
  log = recordEdit(log, afterFirst, { ...base, password: 'gh-new-2', label: 'GitHub (work)' }, { change: 'chg_gh2', entry: github.id }, new Date('2026-12-05T09:02:00.000Z'));
  const payload: ChangesPayload = {
    format: CHANGES_FORMAT,
    version: CHANGES_VERSION,
    createdAt: '2026-12-05T09:03:00.000Z',
    device: 'fixture01',
    deviceName: 'Chrome on Linux',
    baseExportedAt: opened.payload.exportedAt,
    changes: log,
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    join(OUT, 'SecretVault-changes-fixture01.svchanges'),
    await encryptChangesFile(JSON.stringify(payload), opened.key, opened.file),
  );
});
