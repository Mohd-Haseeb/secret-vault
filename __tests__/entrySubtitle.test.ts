import { entrySubtitle } from '../src/components/vault/EntryRow';
import type { SecretSummary } from '../src/types';

const base = {
  id: 'a',
  label: 'Entry',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as SecretSummary;
const id = (fields: Record<string, string>, extra: Partial<SecretSummary> = {}): SecretSummary => ({
  ...base,
  kind: 'identity',
  fields: Object.entries(fields).map(([key, value]) => ({ key, label: key, value })),
  ...extra,
});

describe('entrySubtitle', () => {
  it('names an ID document by its type and holder, never its number or folder', () => {
    expect(entrySubtitle(id({ docType: 'passport', holder: 'A. Morgan' }, { collection: 'Travel' }))).toBe(
      'Passport · A. Morgan',
    );
    expect(entrySubtitle(id({ docType: 'other', holder: 'A. Morgan' }))).toBe('ID document · A. Morgan');
    expect(entrySubtitle(id({}))).toBe('ID document');
  });

  it('keeps the username, folder, then kind order for other entries', () => {
    expect(entrySubtitle({ ...base, kind: 'login', username: 'me', collection: 'Work' })).toBe('me');
    expect(entrySubtitle({ ...base, kind: 'login', collection: 'Work' })).toBe('Work');
  });
});
