import { linking, parsePath } from '../src/navigation/linking';
import { DEEP_LINK_PREFIX } from '../src/navigation/types';
import { ENTRY_KIND_ORDER } from '../src/vault/templates';

describe('linking config', () => {
  it('uses the secretvault:// prefix', () => {
    expect(DEEP_LINK_PREFIX).toBe('secretvault://');
    expect(linking.prefixes).toEqual(['secretvault://']);
  });

  const stateFor = (path: string) => linking.getStateFromPath!(path, {} as never) as any;

  it('builds a stack state whose index is the last route', () => {
    const state = stateFor('new/card');
    expect(state.routes.map((r: any) => r.name)).toEqual(['VaultList', 'SecretEditor']);
    expect(state.index).toBe(1);
    expect(state.routes[1].params).toEqual({ kind: 'card' });
  });

  it('single-route links have index 0', () => {
    expect(stateFor('search')).toMatchObject({ index: 0, routes: [{ name: 'VaultList', params: { focusSearch: true } }] });
    expect(stateFor('')).toMatchObject({ index: 0, routes: [{ name: 'VaultList' }] });
  });

  it('never routes to screens that read secrets or settings', () => {
    const allowed = new Set(['VaultList', 'SecretEditor', 'PasswordGenerator']);
    const paths = ['search', 'new/login', 'generate', 'pending-save', 'settings', 'backup', 'import', 'detail/abc', 'secret/abc', 'health'];
    for (const path of paths) {
      for (const route of parsePath(path)) expect(allowed.has(route.name)).toBe(true);
    }
  });
});

describe('parsePath edge cases', () => {
  it('covers every creatable kind except passkey', () => {
    const kinds = (ENTRY_KIND_ORDER as string[]).filter((k) => k !== 'passkey');
    expect(kinds.length).toBeGreaterThan(0);
    for (const kind of kinds) {
      expect(parsePath(`new/${kind}`)[1]).toEqual({ name: 'SecretEditor', params: { kind } });
    }
  });

  it('is case sensitive: wrong-case routes fall back to the vault list, wrong-case kinds to login', () => {
    expect(parsePath('New/wifi')).toEqual([{ name: 'VaultList' }]);
    expect(parsePath('SEARCH')).toEqual([{ name: 'VaultList' }]);
    expect(parsePath('new/WiFi')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'login' } });
  });

  it('ignores extra path segments after the kind and after the route', () => {
    expect(parsePath('new/wifi/extra/more')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'wifi' } });
    expect(parsePath('search/anything')).toEqual([{ name: 'VaultList', params: { focusSearch: true } }]);
    expect(parsePath('generate/x')).toEqual([{ name: 'VaultList' }, { name: 'PasswordGenerator' }]);
  });

  it('pending-save (with ids, queries or slashes) only opens the vault list', () => {
    for (const path of ['pending-save', '/pending-save/', 'pending-save/abc123', 'pending-save?id=1#x']) {
      expect(parsePath(path)).toEqual([{ name: 'VaultList' }]);
    }
  });

  it('treats a query string or fragment before any slash as part of the end of the path', () => {
    expect(parsePath('generate?foo=bar')).toEqual([{ name: 'VaultList' }, { name: 'PasswordGenerator' }]);
    expect(parsePath('new/apiKey#frag')[1]).toEqual({ name: 'SecretEditor', params: { kind: 'apiKey' } });
    expect(parsePath('?x=1')).toEqual([{ name: 'VaultList' }]);
    expect(parsePath('#only')).toEqual([{ name: 'VaultList' }]);
  });

  it('survives malformed input without throwing', () => {
    const odd = ['///', '//new//wifi', 'new/%00', 'new/%', 'new/ wifi', 'new/wifi ', ' new/wifi', 'new/\u0000', '%2e%2e/new', 'a'.repeat(10000)];
    for (const path of odd) {
      expect(() => parsePath(path)).not.toThrow();
      const routes = parsePath(path);
      expect(routes[0].name).toBe('VaultList');
    }
  });

  it('never carries url text into route params (only a vetted kind)', () => {
    const [, editor] = parsePath('new/https://evil.example/?kind=passkey');
    expect(editor).toEqual({ name: 'SecretEditor', params: { kind: 'login' } });
  });
});
