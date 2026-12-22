import {
  buildWifiQrPayload,
  createEmptyDraft,
  createSecretEntry,
  formatRelativeTime,
  isLoginEntry,
  toSecretSummary,
} from '../src/vault/vaultHelpers';
import { computePasswordHealth } from '../src/vault/health';
import { SecretSummary } from '../src/types';

describe('buildWifiQrPayload', () => {
  it('builds a WPA payload', () => {
    expect(buildWifiQrPayload({ ssid: 'Home', security: 'WPA', password: 'pw' })).toBe(
      'WIFI:T:WPA;S:Home;P:pw;;',
    );
  });
  it('escapes special characters and flags hidden networks', () => {
    expect(
      buildWifiQrPayload({
        ssid: 'a;b,c:d"e\\f',
        security: 'WEP',
        password: 'p;w',
        hidden: true,
      }),
    ).toBe('WIFI:T:WEP;S:a\\;b\\,c\\:d\\"e\\\\f;P:p\\;w;H:true;;');
  });
  it('omits the password for open networks', () => {
    expect(buildWifiQrPayload({ ssid: 'Cafe', security: 'nopass', password: '' })).toBe(
      'WIFI:T:nopass;S:Cafe;;',
    );
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-06-15T12:00:00.000Z');
  it('formats ranges', () => {
    expect(formatRelativeTime(undefined, now)).toBe('Never');
    expect(formatRelativeTime('2026-06-15T11:59:40.000Z', now)).toBe('just now');
    expect(formatRelativeTime('2026-06-15T11:55:00.000Z', now)).toBe('5 min ago');
    expect(formatRelativeTime('2026-06-15T09:00:00.000Z', now)).toBe('3 hr ago');
    expect(formatRelativeTime('2026-06-12T12:00:00.000Z', now)).toBe('3 days ago');
    expect(formatRelativeTime('2025-03-10T12:00:00.000Z', now)).toBe('Mar 2025');
  });
});

describe('createEmptyDraft', () => {
  it('seeds template fields', () => {
    const card = createEmptyDraft('card');
    expect(card.kind).toBe('card');
    expect(card.fields.map((f) => f.key)).toEqual(['holder', 'expiry']);
    expect(card.secretFields.map((f) => f.key)).toEqual(['cvv', 'pin']);
    expect(card.fields.every((f) => f.value === '')).toBe(true);
  });
  it('defaults wifi security to WPA', () => {
    const wifi = createEmptyDraft('wifi');
    expect(wifi.fields.find((f) => f.key === 'security')?.value).toBe('WPA');
    expect(wifi.fields.find((f) => f.key === 'ssid')?.value).toBe('');
  });
});

describe('isLoginEntry / createSecretEntry', () => {
  it('only counts login-kind entries with username or websites', () => {
    expect(isLoginEntry({ username: 'a' })).toBe(true);
    expect(isLoginEntry({ kind: 'login' })).toBe(false);
    expect(isLoginEntry({ kind: 'apiKey', websites: ['x.com'] })).toBe(false);
  });
  it('keeps secret material out of summaries', () => {
    const draft = {
      ...createEmptyDraft('card'),
      label: 'Visa',
      secret: '4111',
      totp: '',
    };
    draft.fields[0].value = 'Me';
    draft.secretFields[0].value = '123';
    const entry = createSecretEntry(draft);
    expect(entry.secretFieldKeys).toEqual(['cvv']);
    expect(entry.fields).toEqual([{ key: 'holder', label: 'Name on card', value: 'Me' }]);
    expect(entry.passwordChangedAt).toBe(entry.createdAt);
    const summary = toSecretSummary(entry);
    expect(JSON.stringify(summary)).not.toContain('4111');
    expect(JSON.stringify(summary)).not.toContain('"123"');
  });
});

describe('computePasswordHealth', () => {
  const now = Date.parse('2026-06-15T00:00:00.000Z');
  const mk = (id: string, extra: Partial<SecretSummary> = {}): SecretSummary => ({
    id,
    label: id,
    tags: [],
    pinned: false,
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-01T00:00:00.000Z',
    kind: 'login',
    username: 'u',
    ...extra,
  });
  const strong = 'Tr0ub4dor&3-xylophone!Q';

  it('reports weak, reused, old and missing 2FA', () => {
    const entries = [
      mk('weak', { websites: ['a.com'], hasTotp: true }),
      mk('r1', { websites: ['b.com'] }),
      mk('r2'),
      mk('old', { createdAt: '2024-01-01T00:00:00.000Z', passwordChangedAt: '2024-01-01T00:00:00.000Z' }),
      mk('fine', { hasTotp: true }),
      mk('card', { kind: 'card' }),
    ];
    const values = new Map([
      ['weak', 'qz7k'],
      ['r1', strong + 'x'],
      ['r2', strong + 'x'],
      ['old', strong + 'y'],
      ['fine', strong + 'z'],
      ['card', '4111111111111111'],
    ]);
    const report = computePasswordHealth(entries, values, now);
    expect(report.checkedCount).toBe(5);
    expect(report.weak.map((w) => w.id)).toEqual(['weak']);
    expect(report.reused).toEqual([['r1', 'r2']]);
    expect(report.old.map((o) => o.id)).toEqual(['old']);
    expect(report.withoutTotp).toEqual(['r1']);
    // problem entries: weak, r1, r2 => 3 of 5 (age alone is informational)
    expect(report.score).toBe(40);
  });

  it('scores 100 when nothing is checked', () => {
    expect(computePasswordHealth([], new Map(), now).score).toBe(100);
  });
});
