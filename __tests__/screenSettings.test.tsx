import { act, fireEvent, screen } from '@testing-library/react-native';
import React from 'react';
import SettingsScreen from '../src/screens/SettingsScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

function renderSettings() {
  let nav: any;
  const Wrapped = (props: any) => {
    nav = props.navigation;
    return <SettingsScreen {...props} />;
  };
  const utils = renderScreen(Wrapped, undefined, 'Settings');
  return { ...utils, getNav: () => nav };
}

beforeEach(() => {
  vaultMock.reset();
});

describe('SettingsScreen', () => {
  it('renders Security, Appearance, Clipboard, Data, and About sections with trashed badge count', async () => {
    vaultMock.reset({
      trashedEntries: [
        makeEntry({ id: 't1', label: 'Old Login', deletedAt: '2026-12-01T00:00:00.000Z' }),
        makeEntry({ id: 't2', label: 'Old Note', deletedAt: '2026-12-02T00:00:00.000Z' }),
      ],
    });
    renderSettings();

    expect(await screen.findByText('Security')).toBeTruthy();
    expect(screen.getByText('Appearance')).toBeTruthy();
    expect(screen.getByText('Clipboard')).toBeTruthy();
    expect(screen.getByText('Data')).toBeTruthy();
    expect(screen.getByText('About')).toBeTruthy();

    expect(screen.getByText('Backup & restore')).toBeTruthy();
    expect(screen.getByText('Import from another app')).toBeTruthy();
    expect(screen.getByText('Password health')).toBeTruthy();
    expect(screen.getByText('Password generator')).toBeTruthy();
    expect(screen.getByText('Recently deleted')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();

    // Flush diagnostics count effect
    await act(async () => {});
  });

  it('toggles "Block screenshots" and "Require authentication to reveal" via updateSettings', async () => {
    vaultMock.reset({ supportsRuntimeDeviceAuth: true });
    renderSettings();
    await screen.findByText('Security');

    await act(async () => {
      fireEvent.press(screen.getByRole('switch', { name: /Block screenshots/ }));
    });
    expect(vaultMock.actions.updateSettings).toHaveBeenCalledWith({ blockScreenshots: false });

    await act(async () => {
      fireEvent.press(screen.getByRole('switch', { name: /Require authentication to reveal/ }));
    });
    expect(vaultMock.actions.updateSettings).toHaveBeenCalledWith({ requireAuthOnReveal: true });
  });

  it('shows "Lock now" only when supportsRuntimeDeviceAuth is true and calls lockNow on press', async () => {
    vaultMock.reset({ supportsRuntimeDeviceAuth: false });
    renderSettings();
    await screen.findByText('Security');
    expect(screen.queryByText('Lock now')).toBeNull();
    await act(async () => {});

    vaultMock.reset({ supportsRuntimeDeviceAuth: true });
    renderSettings();
    const lockRow = await screen.findByText('Lock now');
    fireEvent.press(lockRow);
    expect(vaultMock.actions.lockNow).toHaveBeenCalledTimes(1);
    await act(async () => {});
  });

  it.each([
    ['Recently deleted', 'Trash'],
    ['Backup & restore', 'Backup'],
    ['Import from another app', 'Import'],
    ['Password health', 'PasswordHealth'],
    ['Password generator', 'PasswordGenerator'],
  ])('navigates from "%s" to "%s"', async (rowTitle, routeName) => {
    const { getNav } = renderSettings();
    const row = await screen.findByText(rowTitle);
    const navigateSpy = jest.spyOn(getNav(), 'navigate').mockImplementation(() => undefined);

    fireEvent.press(row);
    expect(navigateSpy).toHaveBeenCalledWith(routeName);
    await act(async () => {});
  });
});
