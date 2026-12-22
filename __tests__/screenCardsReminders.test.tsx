import { act, fireEvent, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, Linking, Platform } from 'react-native';
import AutofillSettings from '../src/components/settings/AutofillSettings';
import ReminderSettings from '../src/components/settings/ReminderSettings';
import { renderScreen } from './support/renderScreen';
import { baseSettings, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

const mockPermission = jest.fn();

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('../modules/vault-autofill', () => ({
  isCardAutofillSupported: () => true,
  isCredentialProviderSupported: () => false,
  isCredentialProviderEnabled: async () => false,
  openCredentialProviderSettings: async () => true,
  areRemindersSupported: () => true,
  getNotificationPermission: () => mockPermission(),
}));

quietActWarnings();

const autofillOn = {
  autofill: { supported: true, serviceSelected: true, browsers: [] },
  settings: { ...baseSettings, autofillEnabled: true },
};
const realOS = Platform.OS;

beforeEach(() => {
  vaultMock.reset();
  mockPermission.mockResolvedValue('granted');
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'android' });
});
afterAll(() => {
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => realOS });
});

async function show(component: React.ComponentType) {
  renderScreen(component);
  await act(async () => {});
}

describe('Fill payment cards row', () => {
  it('says what is copied and toggles through the vault', async () => {
    vaultMock.reset(autofillOn);
    await show(AutofillSettings);
    expect(screen.getByText(/Never PINs, notes or custom fields/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('switch', { name: /Fill payment cards/ }));
    });
    expect(vaultMock.actions.setCardAutofillEnabled).toHaveBeenCalledWith(true);
  });

  it('is hidden while autofill is off, and on iOS', async () => {
    vaultMock.reset({ ...autofillOn, settings: { ...baseSettings } });
    await show(AutofillSettings);
    expect(screen.queryByText('Fill payment cards')).toBeNull();

    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
    vaultMock.reset(autofillOn);
    await show(AutofillSettings);
    expect(screen.queryByText('Fill payment cards')).toBeNull();
  });

  it('names the vault password instead of the screen lock', async () => {
    vaultMock.reset(autofillOn);
    await show(AutofillSettings);
    expect(screen.getByText(/fingerprint, face or screen lock/)).toBeTruthy();

    vaultMock.reset({
      ...autofillOn,
      vaultGate: { password: 'on', biometrics: 'on', biometricsAvailable: true },
    });
    await show(AutofillSettings);
    expect(screen.getAllByText(/fingerprint, face or vault password/).length).toBeGreaterThan(0);
  });

  it('explains that iPhone AutoFill is off while a vault password is set', async () => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'ios' });
    vaultMock.reset({
      autofill: { supported: true, serviceSelected: false, browsers: [] },
      vaultGate: { password: 'on', biometrics: 'off', biometricsAvailable: false },
    });
    await show(AutofillSettings);
    expect(screen.getByText('Not available with a vault password')).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  });
});

describe('Reminders row', () => {
  const toggle = () => screen.getByRole('switch', { name: /Remind me before things expire/ });

  it('turns reminders on through the vault', async () => {
    vaultMock.actions.setExpiryReminders.mockResolvedValue(true);
    await show(ReminderSettings);
    await act(async () => {
      fireEvent.press(toggle());
    });
    expect(vaultMock.actions.setExpiryReminders).toHaveBeenCalledWith(true);
  });

  it('offers system settings when notifications are refused', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const open = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    mockPermission.mockResolvedValue('denied');
    vaultMock.actions.setExpiryReminders.mockResolvedValue(false);
    await show(ReminderSettings);
    await act(async () => {
      fireEvent.press(toggle());
    });
    expect(alert).toHaveBeenCalledWith(
      'Notifications are blocked',
      expect.any(String),
      expect.any(Array),
    );
    const buttons = alert.mock.calls[0][2]!;
    act(() => buttons.find((b) => b.text === 'Open settings')!.onPress!());
    expect(vaultMock.actions.noteLeavingApp).toHaveBeenCalled();
    expect(open).toHaveBeenCalled();
    alert.mockRestore();
  });

  it('shows that a permission taken away later blocks reminders', async () => {
    mockPermission.mockResolvedValue('denied');
    vaultMock.reset({ settings: { ...baseSettings, expiryReminders: true } });
    await show(ReminderSettings);
    expect(screen.getByText('Blocked: no reminder will show.')).toBeTruthy();
    expect(screen.getByText('Allow notifications')).toBeTruthy();
  });
});
