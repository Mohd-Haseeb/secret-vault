import { entryAccessibilityActions } from '../src/components/vault/EntryRow';
import { SecretSummary } from '../src/types';

const summary = (patch: Partial<SecretSummary>): SecretSummary =>
  ({
    id: '1',
    label: 'GitHub',
    tags: [],
    collection: '',
    notes: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }) as SecretSummary;

describe('entryAccessibilityActions', () => {
  it('offers every copy the row supports, then quick actions', () => {
    const actions = entryAccessibilityActions(
      summary({ kind: 'login', username: 'me@x.com', hasTotp: true }),
    );
    expect(actions.map((a) => a.label)).toEqual([
      'Copy password',
      'Copy username',
      'Copy 2FA code',
      'Quick actions',
    ]);
  });

  it('uses the kind’s value name and never offers copying a passkey', () => {
    expect(entryAccessibilityActions(summary({ kind: 'apiKey' })).map((a) => a.name)).toEqual([
      'copy',
      'longpress',
    ]);
    expect(entryAccessibilityActions(summary({ kind: 'apiKey' }))[0].label).toBe('Copy key');
    expect(
      entryAccessibilityActions(summary({ kind: 'passkey', username: 'me' })).map((a) => a.name),
    ).toEqual(['copyUsername', 'longpress']);
  });
});
