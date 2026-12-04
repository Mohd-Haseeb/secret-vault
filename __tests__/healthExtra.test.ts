import { SecretSummary } from '../src/types';
import { computePasswordHealth } from '../src/vault/health';

const now = Date.parse('2026-06-15T12:00:00.000Z');

const entry = (id: string, extra: Partial<SecretSummary> = {}): SecretSummary => ({
  id,
  label: id,
  tags: [],
  pinned: false,
  createdAt: '2026-05-01T00:00:00.000Z',
  updatedAt: '2026-05-01T00:00:00.000Z',
  ...extra,
});

describe('expanded health checks (cards and API keys)', () => {
  it('flags expired and soon-to-expire cards while ignoring later or invalid ones', () => {
    const entries = [
      entry('expired-mm-yy', {
        kind: 'card',
        fields: [{ key: 'expiry', label: 'Expiry', value: '05/26' }],
      }),
      entry('expiring-current-month', {
        kind: 'card',
        fields: [{ key: 'expiry', label: 'Expiry', value: '06/26' }],
      }),
      entry('expiring-within-60d-yyyy', {
        kind: 'card',
        fields: [{ key: 'expiry', label: 'Expiry', value: '07/2026' }],
      }),
      entry('safe-later', {
        kind: 'card',
        fields: [{ key: 'expiry', label: 'Expiry', value: '09/26' }],
      }),
      entry('invalid-exp', {
        kind: 'card',
        fields: [{ key: 'expiry', label: 'Expiry', value: '13/26' }],
      }),
      entry('no-exp', { kind: 'card' }),
    ];

    const report = computePasswordHealth(entries, new Map(), now);
    expect(report.expiringCards).toEqual([
      { id: 'expired-mm-yy', expiry: '05/26', expired: true },
      { id: 'expiring-current-month', expiry: '06/26', expired: false },
      { id: 'expiring-within-60d-yyyy', expiry: '07/2026', expired: false },
    ]);
    expect(report.checkedCount).toBe(0);
    expect(report.score).toBe(100);
  });

  it('flags API keys unrotated for more than a year without affecting password score', () => {
    const entries = [
      entry('pw-ok', {
        kind: 'login',
        username: 'u',
        hasTotp: true,
      }),
      entry('api-old-created', {
        kind: 'apiKey',
        createdAt: '2025-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      }),
      entry('api-old-changed', {
        kind: 'apiKey',
        createdAt: '2024-01-01T00:00:00.000Z',
        passwordChangedAt: '2025-05-01T00:00:00.000Z',
      }),
      entry('api-rotated', {
        kind: 'apiKey',
        createdAt: '2024-01-01T00:00:00.000Z',
        passwordChangedAt: '2026-01-01T00:00:00.000Z',
      }),
    ];

    const values = new Map([['pw-ok', 'Tr0ub4dor&3-xylophone!Q']]);
    const report = computePasswordHealth(entries, values, now);
    expect(report.oldApiKeys).toEqual([
      { id: 'api-old-created', changedAt: '2025-01-01T00:00:00.000Z' },
      { id: 'api-old-changed', changedAt: '2025-05-01T00:00:00.000Z' },
    ]);
    expect(report.checkedCount).toBe(1);
    expect(report.score).toBe(100);
  });
});
