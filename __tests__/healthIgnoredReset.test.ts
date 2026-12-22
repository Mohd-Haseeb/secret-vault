import { buildBackupPayload, parseBackupPayload } from '../src/backup/backupData';
import { mergeUpdate } from '../src/backup/changesData';
import type { SecretSummary } from '../src/types';
import { LoginBundle, mergeLogins } from '../src/vault/duplicates';

const summary: SecretSummary = {
  id: 'a',
  label: 'A',
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  healthIgnored: ['reused'],
};
const at = '2026-02-01T00:00:00.000Z';

describe('dismissed health warnings', () => {
  it('are dropped by a browser edit of the password, not by other edits', () => {
    const update = (set: { password?: string; notes?: string }) =>
      mergeUpdate(
        summary,
        'old-pw',
        [],
        { id: 'c', op: 'update', entryId: 'a', at, baseUpdatedAt: summary.updatedAt, set },
        at,
      ).summary.healthIgnored;
    expect(update({ password: 'new-pw' })).toBeUndefined();
    expect(update({ password: 'old-pw', notes: 'n' })).toEqual(['reused']);
  });

  it('are kept by a merge unless the password came from another login', () => {
    const bundle = (secret: string): LoginBundle => ({
      summary,
      secret,
      secretFields: [],
      totp: null,
      history: [],
    });
    expect(mergeLogins(bundle('pw'), [bundle('other')], at).summary.healthIgnored).toEqual(['reused']);
    expect(mergeLogins(bundle(''), [bundle('other')], at).summary.healthIgnored).toBeUndefined();
  });

  it('survive a backup, without unknown values', () => {
    const payload = buildBackupPayload(
      [
        {
          summary: { ...summary, healthIgnored: ['old', 'bogus', 7] as never },
          secret: 'pw',
          secretFields: [],
          totp: null,
          history: [],
        },
      ],
      '1.0.0',
    );
    const read = parseBackupPayload(JSON.stringify(payload));
    expect(read!.entries[0].summary.healthIgnored).toEqual(['old']);
  });
});
