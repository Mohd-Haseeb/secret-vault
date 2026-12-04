import { act, fireEvent, screen } from '@testing-library/react-native';
import { useWindowDimensions } from 'react-native';
import PasswordHealthScreen from '../src/screens/PasswordHealthScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const report = {
  score: 90, checkedCount: 1, weak: [], reused: [], old: [], common: [], withoutTotp: [],
  generatedAt: '2026-12-01T00:00:00.000Z', unreadableCount: 0,
};
const entry = makeEntry({ id: 'a', label: 'GitHub', kind: 'login', passwordChangedAt: '2026-01-01T00:00:00.000Z' });

async function runCheck() {
  vaultMock.actions.analyzePasswordHealth.mockResolvedValue(report);
  renderScreen(PasswordHealthScreen);
  const target = await screen.findByText('Check passwords');
  await act(async () => {
    fireEvent.press(target);
  });
  expect(await screen.findByText('All passwords look healthy')).toBeTruthy();
}

describe('PasswordHealthScreen report freshness', () => {
  it('drops the report and asks for a new check when an entry changes', async () => {
    vaultMock.reset({ entries: [entry] });
    await runCheck();
    act(() => {
      vaultMock.set({ entries: [{ ...entry, passwordChangedAt: '2026-12-04T00:00:00.000Z' }] });
    });
    expect(screen.getByText('Out of date. Check again.')).toBeTruthy();
    expect(screen.queryByText('All passwords look healthy')).toBeNull();
  });

  it('keeps the report when only activity stamps change', async () => {
    vaultMock.reset({ entries: [entry] });
    await runCheck();
    act(() => {
      vaultMock.set({ entries: [{ ...entry, lastViewedAt: '2026-12-04T00:00:00.000Z' }] });
    });
    expect(screen.getByText('All passwords look healthy')).toBeTruthy();
  });
});

describe('PasswordHealthScreen report key', () => {
  it('keeps the report when only updatedAt moves (a note or pin edit)', async () => {
    vaultMock.reset({ entries: [entry] });
    await runCheck();
    act(() => {
      vaultMock.set({ entries: [{ ...entry, updatedAt: '2026-12-04T00:00:00.000Z' }] });
    });
    expect(screen.getByText('All passwords look healthy')).toBeTruthy();
  });
});

describe('PasswordHealthScreen tiles', () => {
  it('renders all four tiles (2x2 layout is chosen by width or font scale)', async () => {
    vaultMock.reset({ entries: [entry] });
    renderScreen(PasswordHealthScreen);
    for (const label of ['Weak', 'Common', 'Reused', 'Old']) {
      expect(await screen.findByLabelText(`${label}: not checked yet`)).toBeTruthy();
    }
    expect(useWindowDimensions).toBeDefined();
  });
});
