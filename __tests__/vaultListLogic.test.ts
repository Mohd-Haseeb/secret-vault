import { buildHaystack, comparators, lastUsedAt, selectCodeEntries } from '../src/components/vault/listLogic';
import { SecretSummary } from '../src/types';

const base = (patch: Partial<SecretSummary>): SecretSummary => ({
  id: patch.id ?? 'id',
  label: 'Entry',
  tags: [],
  pinned: false,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...patch,
});

describe('lastUsedAt', () => {
  it('takes the latest of viewed, copied and autofilled', () => {
    const entry = base({
      lastViewedAt: '2026-03-01T00:00:00.000Z',
      lastCopiedAt: '2026-05-01T00:00:00.000Z',
      lastAutofilledAt: '2026-04-01T00:00:00.000Z',
    });
    expect(lastUsedAt(entry)).toBe('2026-05-01T00:00:00.000Z');
  });

  it('falls back to updatedAt for never-used entries', () => {
    expect(lastUsedAt(base({ updatedAt: '2026-02-02T00:00:00.000Z' }))).toBe('2026-02-02T00:00:00.000Z');
  });
});

describe('recent sort', () => {
  it('orders by last use, newest first', () => {
    const a = base({ id: 'a', updatedAt: '2026-06-01T00:00:00.000Z' });
    const b = base({ id: 'b', lastCopiedAt: '2026-07-01T00:00:00.000Z' });
    const c = base({ id: 'c', lastAutofilledAt: '2026-05-01T00:00:00.000Z' });
    expect([a, b, c].sort(comparators.recent).map((e) => e.id)).toEqual(['b', 'a', 'c']);
  });
});

describe('buildHaystack', () => {
  it('includes the Wi-Fi network name and passkey site, not opaque passkey fields', () => {
    const wifi = base({
      kind: 'wifi',
      fields: [{ key: 'ssid', label: 'Network name', value: 'HomeNet-5G' }],
    });
    expect(buildHaystack(wifi)).toContain('homenet-5g');

    const passkey = base({
      kind: 'passkey',
      fields: [
        { key: 'rpId', label: 'Website or app', value: 'example.com' },
        { key: 'credentialId', label: 'Credential ID', value: 'ZZOPAQUEID' },
      ],
    });
    const haystack = buildHaystack(passkey);
    expect(haystack).toContain('example.com');
    expect(haystack).not.toContain('zzopaqueid');
  });
});

describe('selectCodeEntries', () => {
  it('lists only entries with 2FA, pinned first then by name, filtered by search', () => {
    const entries = [
      base({ id: 'z', label: 'Zoom', hasTotp: true }),
      base({ id: 'n', label: 'No code' }),
      base({ id: 'a', label: 'amazon', hasTotp: true }),
      base({ id: 'p', label: 'Pinned bank', hasTotp: true, pinned: true }),
    ];
    expect(selectCodeEntries(entries, '').map((e) => e.id)).toEqual(['p', 'a', 'z']);
    expect(selectCodeEntries(entries, '  ZOO ').map((e) => e.id)).toEqual(['z']);
    expect(selectCodeEntries(entries, 'no code')).toEqual([]);
  });
});
