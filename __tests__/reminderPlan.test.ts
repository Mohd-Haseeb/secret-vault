import type { SecretSummary } from '../src/types';
import { dueEntries, MAX_REMINDERS, reminderTimes } from '../src/vault/reminderPlan';

const now = new Date(2026, 0, 15, 12, 0).getTime();
const at10 = (y: number, month: number, day: number) => new Date(y, month - 1, day, 10).getTime();

function entry(id: string, patch: Partial<SecretSummary>): SecretSummary {
  return {
    id,
    label: id,
    tags: [],
    pinned: false,
    createdAt: new Date(2025, 2, 3, 23, 30).toISOString(),
    updatedAt: new Date(2025, 2, 3).toISOString(),
    ...patch,
  };
}
const expiry = (value: string) => [{ key: 'expiry', label: 'Expiry', value }];

describe('reminderTimes', () => {
  it('reminds 30 days before a card expires, at 10:00 local time', () => {
    // Good until 30 June; 30 days earlier is 31 May.
    expect(reminderTimes([entry('c', { kind: 'card', fields: expiry('06/26') })], now)).toEqual([
      at10(2026, 5, 31),
    ]);
  });

  it('reminds 180 and 30 days before an ID document expires', () => {
    expect(
      reminderTimes([entry('p', { kind: 'identity', fields: expiry('2027-03-31') })], now),
    ).toEqual([at10(2026, 10, 2), at10(2027, 3, 1)]);
  });

  it('reminds when an API key turns a year old, from its last change', () => {
    expect(reminderTimes([entry('k', { kind: 'apiKey' })], now)).toEqual([at10(2026, 3, 3)]);
    const rotated = entry('r', {
      kind: 'apiKey',
      passwordChangedAt: new Date(2025, 6, 9, 1, 0).toISOString(),
    });
    expect(reminderTimes([rotated], now)).toEqual([at10(2026, 7, 9)]);
  });

  it('ignores past times, trashed entries, other kinds and unreadable dates', () => {
    expect(
      reminderTimes(
        [
          entry('soon', { kind: 'card', fields: expiry('01/26') }),
          entry('gone', { kind: 'card', fields: expiry('06/26'), deletedAt: '2026-01-01T00:00:00Z' }),
          entry('login', { kind: 'login', fields: expiry('06/26') }),
          entry('junk', { kind: 'identity', fields: expiry('next year') }),
          entry('old', { kind: 'apiKey', createdAt: new Date(2020, 0, 1).toISOString() }),
        ],
        now,
      ),
    ).toEqual([]);
  });

  it('merges the same day, sorts, and keeps at most 20', () => {
    const cards = [1, 2].map((n) => entry(`c${n}`, { kind: 'card', fields: expiry('06/26') }));
    expect(reminderTimes(cards, now)).toHaveLength(1);
    const many = Array.from({ length: 40 }, (_, i) =>
      entry(`d${i}`, { kind: 'identity', fields: expiry(`${2070 - i}-03-31`) }),
    );
    const times = reminderTimes(many, now);
    expect(times).toHaveLength(MAX_REMINDERS);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });
});

describe('dueEntries', () => {
  const ids = (list: SecretSummary[]) => list.map((e) => e.id);
  // Reminder on 31 May 2026, 10:00.
  const card = entry('card', { kind: 'card', fields: expiry('06/26') });
  // Reminders on 2 Oct 2026 and 1 Mar 2027.
  const passport = entry('passport', { kind: 'identity', fields: expiry('2027-03-31') });

  it('lists what became due, from the moment its reminder fires', () => {
    expect(ids(dueEntries([passport, card], at10(2026, 5, 31) - 1, 0))).toEqual([]);
    expect(ids(dueEntries([passport, card], at10(2026, 5, 31), 0))).toEqual(['card']);
  });

  it('stays quiet after it was dismissed, until the next reminder', () => {
    const dismissed = at10(2026, 10, 3);
    expect(ids(dueEntries([passport], at10(2026, 10, 2) + 1, 0))).toEqual(['passport']);
    expect(ids(dueEntries([passport], at10(2026, 10, 20), dismissed))).toEqual([]);
    expect(ids(dueEntries([passport], at10(2027, 3, 1), dismissed))).toEqual(['passport']);
  });

  it('drops old news and trashed entries', () => {
    expect(ids(dueEntries([card], at10(2026, 9, 1), 0))).toEqual([]);
    expect(ids(dueEntries([{ ...card, deletedAt: new Date(now).toISOString() }], at10(2026, 6, 2), 0))).toEqual([]);
  });
});
