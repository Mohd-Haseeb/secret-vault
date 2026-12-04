import { act, fireEvent, screen } from '@testing-library/react-native';
import { Alert } from 'react-native';
import DuplicatesScreen from '../src/screens/DuplicatesScreen';
import PasswordHealthScreen from '../src/screens/PasswordHealthScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const dupes = [
  makeEntry({ id: 'a', label: 'GitHub', kind: 'login', username: 'me', websites: ['github.com'], updatedAt: '2026-05-01T00:00:00.000Z' }),
  makeEntry({ id: 'b', label: 'GitHub (old)', kind: 'login', username: 'me', websites: ['www.github.com'], updatedAt: '2026-02-01T00:00:00.000Z' }),
  makeEntry({ id: 'c', label: 'Bank', kind: 'login', username: 'me', websites: ['mybank.example'] }),
];

describe('DuplicatesScreen', () => {
  it('shows the empty state when there are no duplicates', async () => {
    vaultMock.reset({ entries: [dupes[0], dupes[2]] });
    renderScreen(DuplicatesScreen);
    expect(await screen.findByText('No duplicates found')).toBeTruthy();
  });

  it('lists each duplicate group and keeps the newest by default', async () => {
    vaultMock.reset({ entries: dupes });
    renderScreen(DuplicatesScreen);
    expect(await screen.findByText('2 logins for me')).toBeTruthy();
    expect(screen.getByLabelText('GitHub, kept')).toBeTruthy();
    expect(screen.getByLabelText('GitHub (old), tap to keep')).toBeTruthy();
    expect(screen.queryByText('Bank')).toBeNull();
  });

  it('merge asks for confirmation first, and only Merge calls mergeEntries', async () => {
    vaultMock.reset({ entries: dupes });
    vaultMock.actions.mergeEntries.mockResolvedValue(true);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderScreen(DuplicatesScreen);
    fireEvent.press(await screen.findByText('Merge into selected'));
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert.mock.calls[0][0]).toBe('Merge 2 logins?');
    expect(vaultMock.actions.mergeEntries).not.toHaveBeenCalled();

    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Merge']);
    buttons[0].onPress?.();
    expect(vaultMock.actions.mergeEntries).not.toHaveBeenCalled();
    await act(async () => {
      buttons[1].onPress?.();
    });
    expect(vaultMock.actions.mergeEntries).toHaveBeenCalledWith('a', ['b']);
    alert.mockRestore();
  });

  it('double-tapping Merge opens one dialog; rows expose radio state', async () => {
    vaultMock.reset({ entries: dupes });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderScreen(DuplicatesScreen);
    const merge = await screen.findByText('Merge into selected');
    fireEvent.press(merge);
    fireEvent.press(merge);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('radio', { selected: true, name: 'GitHub, kept' })).toBeTruthy();
    expect(screen.getByRole('radio', { selected: false, name: 'GitHub (old), tap to keep' })).toBeTruthy();
    alert.mockRestore();
  });

  it('choosing a different login to keep changes what is merged into', async () => {
    vaultMock.reset({ entries: dupes });
    vaultMock.actions.mergeEntries.mockResolvedValue(true);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    renderScreen(DuplicatesScreen);
    fireEvent.press(await screen.findByLabelText('GitHub (old), tap to keep'));
    expect(screen.getByLabelText('GitHub (old), kept')).toBeTruthy();
    fireEvent.press(screen.getByText('Merge into selected'));
    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    await act(async () => {
      buttons[1].onPress?.();
    });
    expect(vaultMock.actions.mergeEntries).toHaveBeenCalledWith('b', ['a']);
    alert.mockRestore();
  });
});

describe('PasswordHealthScreen', () => {
  it('shows a Duplicate logins row when duplicates exist, opening the Duplicates screen', async () => {
    vaultMock.reset({ entries: dupes });
    renderScreen(PasswordHealthScreen);
    expect(await screen.findByText('Duplicate logins')).toBeTruthy();
    expect(screen.getByText('1 login is saved more than once. Review and merge.')).toBeTruthy();
  });

  it('hides the Duplicate logins row when there are none', async () => {
    vaultMock.reset({ entries: [dupes[0], dupes[2]] });
    renderScreen(PasswordHealthScreen);
    expect(await screen.findByText('Check passwords')).toBeTruthy();
    expect(screen.queryByText('Duplicate logins')).toBeNull();
  });

  it('runs the check through analyzePasswordHealth and shows the result', async () => {
    vaultMock.reset({ entries: [dupes[0]] });
    vaultMock.actions.analyzePasswordHealth.mockResolvedValue({
      score: 100, checkedCount: 1, weak: [], reused: [], old: [], common: [], withoutTotp: [], generatedAt: '2026-12-01T00:00:00.000Z', unreadableCount: 0,
    });
    renderScreen(PasswordHealthScreen);
    const target = await screen.findByText('Check passwords');
    await act(async () => {
      fireEvent.press(target);
    });
    expect(vaultMock.actions.analyzePasswordHealth).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('All passwords look healthy')).toBeTruthy();
  });
});
