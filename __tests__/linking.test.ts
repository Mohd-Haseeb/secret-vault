import { parsePath } from '../src/navigation/linking';

describe('deep link parsing', () => {
  it('opens the editor for creatable kinds', () => {
    for (const kind of ['login', 'card', 'wifi', 'apiKey', 'note', 'secret']) {
      expect(parsePath(`new/${kind}`)).toEqual([
        { name: 'VaultList' },
        { name: 'SecretEditor', params: { kind } },
      ]);
    }
  });

  it('never opens the editor as a passkey (they only come from the sign-in sheet)', () => {
    expect(parsePath('new/passkey')).toEqual([
      { name: 'VaultList' },
      { name: 'SecretEditor', params: { kind: 'login' } },
    ]);
  });

  it('falls back to a login for unknown or missing kinds', () => {
    expect(parsePath('new/bogus')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'login' } });
    expect(parsePath('new')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'login' } });
    expect(parsePath('new/__proto__')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'login' } });
  });

  it('ignores slashes, query strings and fragments', () => {
    expect(parsePath('/new/wifi/?x=1#y')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'wifi' } });
    expect(parsePath('search?q=bank')).toEqual([{ name: 'VaultList', params: { focusSearch: true } }]);
  });

  it('maps the other routes and sends unknown paths to the vault list', () => {
    expect(parsePath('generate')).toEqual([{ name: 'VaultList' }, { name: 'PasswordGenerator' }]);
    expect(parsePath('pending-save')).toEqual([{ name: 'VaultList' }]);
    expect(parsePath('')).toEqual([{ name: 'VaultList' }]);
    expect(parsePath('settings/../../etc')).toEqual([{ name: 'VaultList' }]);
  });
});
