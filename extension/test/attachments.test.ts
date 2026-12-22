import { describe, expect, it } from 'vitest';
import { withoutAttachments } from '../src/shared/backup';
import { applyChanges } from '../src/shared/changes';
import { parsePayload } from '../src/shared/vault';

describe('withoutAttachments', () => {
  it('drops the attached files and nothing else', () => {
    const file = { format: 'secret-vault-backup', version: 2, data: 'abc' };
    const text = JSON.stringify({ ...file, attachments: { att_1: 'AAAA' } });
    expect(JSON.parse(withoutAttachments(text))).toEqual(file);
  });

  it('leaves a file without attachments, or one that isn’t JSON, as it is', () => {
    const text = '{ "format": "secret-vault-backup" }';
    expect(withoutAttachments(text)).toBe(text);
    expect(withoutAttachments('not json')).toBe('not json');
  });
});

describe('dismissed health warnings', () => {
  const summary = {
    id: 'a',
    label: 'A',
    kind: 'login',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    healthIgnored: ['reused', 'bogus'],
  };
  const read = () =>
    parsePayload(JSON.stringify({ entries: [{ summary, secret: 'pw' }] }))!.entries;

  it('are read without unknown values and dropped by a password change', () => {
    const entries = read();
    expect(entries[0]!.healthIgnored).toEqual(['reused']);
    const change = {
      id: 'c',
      op: 'update' as const,
      entryId: 'a',
      at: '2026-02-01T00:00:00.000Z',
      baseUpdatedAt: summary.updatedAt,
    };
    expect(applyChanges(entries, [{ ...change, set: { notes: 'n' } }])[0]!.healthIgnored).toEqual(['reused']);
    expect(applyChanges(entries, [{ ...change, set: { password: 'new' } }])[0]).not.toHaveProperty('healthIgnored');
  });
});
