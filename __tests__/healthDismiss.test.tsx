import { act, fireEvent, screen } from '@testing-library/react-native';
import PasswordHealthScreen from '../src/screens/PasswordHealthScreen';
import { applyDismissed, computePasswordHealth } from '../src/vault/health';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const now = Date.parse('2026-06-15T12:00:00.000Z');
const STRONG = 'Tr0ub4dor&3-xylophone!Q';
const login = (id: string, extra = {}) =>
  makeEntry({ id, label: id.toUpperCase(), kind: 'login', createdAt: '2026-05-01T00:00:00.000Z', ...extra });

describe('health scoring', () => {
  it('lists an old password without counting it against the score', () => {
    const report = computePasswordHealth(
      [login('a', { createdAt: '2020-01-01T00:00:00.000Z' })],
      new Map([['a', STRONG]]),
      now,
    );
    expect(report.old.map((o) => o.id)).toEqual(['a']);
    expect(report.score).toBe(100);
  });

  it('leaves dismissed warnings out, per entry and category', () => {
    const entries = [
      login('a', { healthIgnored: ['reused'] }),
      login('b'),
      login('c', { healthIgnored: ['weak'] }),
      login('d', { healthIgnored: ['old'] }),
    ];
    const values = new Map([
      ['a', STRONG],
      ['b', STRONG],
      ['c', 'zq1'],
      ['d', 'xv7'],
    ]);
    const report = computePasswordHealth(entries, values, now);
    const view = applyDismissed(report, entries);
    // The other half of the group still shows.
    expect(view.reused).toEqual([{ id: 'b', others: ['a'] }]);
    // Dismissing "old" does not dismiss "weak".
    expect(view.weak.map((w) => w.id)).toEqual(['d']);
    expect(view.dismissed).toEqual([
      { id: 'a', issue: 'reused' },
      { id: 'c', issue: 'weak' },
    ]);
    expect(view.score).toBe(50);
    expect(report.score).toBe(50);
  });

  it('warns about ID documents 180 days ahead and cards 60', () => {
    const doc = (id: string, kind: 'identity' | 'card', expiry: string) =>
      makeEntry({ id, kind, fields: [{ key: 'expiry', label: 'Expiry', value: expiry }] });
    const report = computePasswordHealth(
      [
        doc('passport-soon', 'identity', '2026-11-30'),
        doc('passport-later', 'identity', '2027-02-01'),
        doc('passport-gone', 'identity', '2026-06-01'),
        doc('passport-typo', 'identity', '2026-02-31'),
        doc('card-later', 'card', '11/26'),
      ],
      new Map(),
      now,
    );
    expect(report.expiringCards).toEqual([
      { id: 'passport-soon', expiry: '2026-11-30', expired: false },
      { id: 'passport-gone', expiry: '2026-06-01', expired: true },
    ]);
  });
});

describe('PasswordHealthScreen dismissals', () => {
  const entries = [login('a'), login('b', { healthIgnored: ['old'] })];
  const report = {
    generatedAt: '2026-06-15T12:00:00.000Z',
    checkedCount: 2,
    weak: [{ id: 'a', score: 1 as const }],
    common: [],
    reused: [],
    old: [{ id: 'b', changedAt: '2024-01-01T00:00:00.000Z' }],
    withoutTotp: [],
    score: 50,
  };

  async function check() {
    vaultMock.reset({ entries });
    vaultMock.actions.analyzePasswordHealth.mockResolvedValue(report);
    vaultMock.actions.setHealthIgnored.mockResolvedValue(true);
    renderScreen(PasswordHealthScreen);
    const button = await screen.findByText('Check passwords');
    await act(async () => {
      fireEvent.press(button);
    });
  }

  it('dismisses a warning and updates the score without checking again', async () => {
    await check();
    expect(screen.getByLabelText('Health score 50 out of 100')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Dismiss weak password warning for A'));
    });
    expect(vaultMock.actions.setHealthIgnored).toHaveBeenCalledWith('a', ['weak']);
    act(() => vaultMock.set({ entries: [{ ...entries[0], healthIgnored: ['weak'] }, entries[1]] }));
    expect(screen.getByLabelText('Health score 100 out of 100')).toBeTruthy();
    expect(screen.queryByLabelText('Dismiss weak password warning for A')).toBeNull();
    expect(screen.getByText('All passwords look healthy')).toBeTruthy();
    expect(screen.getByText('Dismissed · 2')).toBeTruthy();
    expect(vaultMock.actions.analyzePasswordHealth).toHaveBeenCalledTimes(1);
  });

  it('keeps dismissed warnings collapsed until asked, and restores them', async () => {
    await check();
    expect(screen.queryByLabelText('Restore not changed for over a year warning for B')).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByText('Dismissed · 1'));
    });
    await act(async () => {
      fireEvent.press(screen.getByLabelText('Restore not changed for over a year warning for B'));
    });
    expect(vaultMock.actions.setHealthIgnored).toHaveBeenCalledWith('b', []);
  });
});
