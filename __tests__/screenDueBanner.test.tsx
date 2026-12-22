import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, screen } from '@testing-library/react-native';
import VaultListScreen from '../src/screens/VaultListScreen';
import type { SecretSummary } from '../src/types';
import { quietActWarnings } from './support/quietAct';
import { renderScreen } from './support/renderScreen';
import { baseSettings, makeEntry, vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const DAY = 24 * 60 * 60 * 1000;
const isoDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const identity = (id: string, label: string, days: number): SecretSummary =>
  makeEntry({
    id,
    label,
    kind: 'identity',
    fields: [{ key: 'expiry', label: 'Expiry date', value: isoDay(Date.now() + days * DAY) }],
  });
const remindersOn = { ...baseSettings, expiryReminders: true };

async function show(state: Record<string, unknown>) {
  vaultMock.reset(state);
  renderScreen(VaultListScreen, undefined, 'VaultList');
  await act(async () => {});
}

afterEach(() => AsyncStorage.clear());

describe('due banner on the vault list', () => {
  it('names the entry a reminder was about, and stays closed once dismissed', async () => {
    await show({ settings: remindersOn, entries: [identity('p', 'Passport', 25)] });
    expect(await screen.findByText('Passport expires soon')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByLabelText(/dismiss/i));
    });
    expect(screen.queryByText('Passport expires soon')).toBeNull();
    expect(Number(await AsyncStorage.getItem('ui.dueBannerDismissedAt'))).toBeGreaterThan(0);
  });

  it('groups several', async () => {
    await show({
      settings: remindersOn,
      entries: [identity('a', 'Passport', 20), identity('b', 'Licence', 22), identity('c', 'Residence card', 24)],
    });
    expect(await screen.findByText('3 entries need a look')).toBeTruthy();
    expect(screen.getByText(/Passport, Licence and 1 more/)).toBeTruthy();
  });

  it('shows nothing while locked, with reminders off, or before anything is due', async () => {
    const soon = [identity('p', 'Passport', 25)];
    await show({ settings: remindersOn, entries: soon, sessionLocked: true });
    expect(screen.queryByText('Passport expires soon')).toBeNull();
    screen.unmount();
    await show({ settings: baseSettings, entries: soon });
    expect(screen.queryByText('Passport expires soon')).toBeNull();
    screen.unmount();
    await show({ settings: remindersOn, entries: [identity('p', 'Passport', 400)] });
    expect(screen.queryByText('Passport expires soon')).toBeNull();
  });
});
