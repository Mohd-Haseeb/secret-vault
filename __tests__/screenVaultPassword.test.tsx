import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import VaultLockOverlay from '../src/components/VaultLockOverlay';
import VaultPasswordPrompt from '../src/components/VaultPasswordPrompt';
import VaultPasswordScreen from '../src/screens/VaultPasswordScreen';
import { ThemeProvider } from '../src/theming';
import { renderScreen } from './support/renderScreen';
import { vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

const metrics = {
  frame: { x: 0, y: 0, width: 400, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};

async function renderPlain(node: React.ReactElement) {
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ThemeProvider>{node}</ThemeProvider>
    </SafeAreaProvider>,
  );
  await act(async () => undefined);
}

const on = { password: 'on', biometrics: 'off', biometricsAvailable: true };

describe('lock screen', () => {
  it('asks for the vault password and reports a wrong one, then the wait', async () => {
    vaultMock.reset({ sessionLocked: true, supportsRuntimeDeviceAuth: true, vaultGate: on });
    await renderPlain(<VaultLockOverlay />);
    expect(screen.queryByText(/screen lock/)).toBeNull();
    expect(screen.queryByText('Use fingerprint or face')).toBeNull();

    vaultMock.actions.submitVaultPassword.mockResolvedValueOnce({ ok: false, waitMs: 0 });
    fireEvent.changeText(screen.getByLabelText('Vault password'), 'nope');
    await act(async () => fireEvent.press(screen.getByLabelText('Unlock')));
    expect(vaultMock.actions.submitVaultPassword).toHaveBeenCalledWith('nope');
    expect(screen.getByText(/isn’t right/)).toBeTruthy();
    expect(screen.getByLabelText('Vault password').props.value).toBe('');

    vaultMock.actions.submitVaultPassword.mockResolvedValueOnce({ ok: false, waitMs: 60_000 });
    fireEvent.changeText(screen.getByLabelText('Vault password'), 'nope');
    await act(async () => fireEvent.press(screen.getByLabelText('Unlock')));
    expect(screen.getByText('Too many wrong tries. Try again in 1 min.')).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText('Vault password'), 'again');
    await act(async () => fireEvent.press(screen.getByLabelText('Unlock')));
    expect(vaultMock.actions.submitVaultPassword).toHaveBeenCalledTimes(2);
  });

  it('offers biometrics when they are on, and says why when they changed', async () => {
    vaultMock.reset({
      sessionLocked: true,
      supportsRuntimeDeviceAuth: true,
      vaultGate: { ...on, biometrics: 'on' },
    });
    await renderPlain(<VaultLockOverlay />);
    await act(async () => fireEvent.press(screen.getByLabelText('Use fingerprint or face')));
    expect(vaultMock.actions.unlockVault).toHaveBeenCalledTimes(1);
    act(() => vaultMock.set({ vaultGate: { ...on, biometrics: 'changed' } }));
    expect(screen.queryByLabelText('Use fingerprint or face')).toBeNull();
    expect(screen.getByText(/on this phone changed/)).toBeTruthy();
  });
});

describe('erasing from the lock screen', () => {
  it('needs the word typed, and can be cancelled', async () => {
    vaultMock.reset({ sessionLocked: true, supportsRuntimeDeviceAuth: true, vaultGate: on });
    await renderPlain(<VaultLockOverlay />);
    expect(screen.queryByText('Forgot your password?')).toBeNull();
    act(() => vaultMock.set({ vaultGate: { ...on, eraseOffered: true } }));
    fireEvent.press(screen.getByText('Forgot your password?'));
    expect(screen.getByText('Erase this vault?')).toBeTruthy();
    expect(screen.queryByLabelText('Vault password')).toBeNull();
    fireEvent.press(screen.getByLabelText('Erase this vault'));
    expect(vaultMock.actions.eraseVault).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText('Cancel'));
    expect(screen.getByLabelText('Vault password')).toBeTruthy();
    fireEvent.press(screen.getByText('Forgot your password?'));
    fireEvent.changeText(screen.getByLabelText('Type ERASE to confirm'), 'erase ');
    await act(async () => fireEvent.press(screen.getByLabelText('Erase this vault')));
    expect(vaultMock.actions.eraseVault).toHaveBeenCalledTimes(1);
  });
});

describe('password prompt', () => {
  it('shows what it is for and cancels the action when closed', async () => {
    vaultMock.reset({ vaultGate: on, passwordRequest: { id: 1, message: 'Export a backup' } });
    await renderPlain(<VaultPasswordPrompt />);
    expect(screen.getByText('Export a backup')).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Close'));
    expect(vaultMock.actions.cancelPasswordRequest).toHaveBeenCalled();
  });
});

describe('settings screen', () => {
  it('sets a password only once both fields match', async () => {
    vaultMock.reset();
    vaultMock.actions.setVaultPassword.mockResolvedValue({ ok: true, waitMs: 0 });
    renderScreen(VaultPasswordScreen);
    expect(await screen.findByText('There’s no way to reset it')).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText('Vault password'), 'hunter22');
    fireEvent.changeText(screen.getByLabelText('Repeat it'), 'hunter2x');
    await act(async () => fireEvent.press(screen.getByLabelText('Set vault password')));
    expect(vaultMock.actions.setVaultPassword).not.toHaveBeenCalled();
    fireEvent.changeText(screen.getByLabelText('Repeat it'), 'hunter22');
    await act(async () => fireEvent.press(screen.getByLabelText('Set vault password')));
    expect(vaultMock.actions.setVaultPassword).toHaveBeenCalledWith('hunter22');
    expect(screen.getByLabelText('Vault password').props.value).toBe('');
  });

  it('asks for the current password to turn it off', async () => {
    vaultMock.reset({ vaultGate: on });
    vaultMock.actions.removeVaultPassword.mockResolvedValue({ ok: true, waitMs: 0 });
    renderScreen(VaultPasswordScreen);
    fireEvent.press(await screen.findByText('Turn off vault password'));
    fireEvent.changeText(screen.getByLabelText('Current vault password'), 'hunter22');
    await act(async () => fireEvent.press(screen.getByLabelText('Turn off')));
    expect(vaultMock.actions.removeVaultPassword).toHaveBeenCalledWith('hunter22');
  });

  it('stays open while a change is being made, and shows a warning instead of plain success', async () => {
    vaultMock.reset({ vaultGate: on });
    let finish: (result: unknown) => void = () => undefined;
    vaultMock.actions.removeVaultPassword.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    renderScreen(VaultPasswordScreen);
    fireEvent.press(await screen.findByText('Turn off vault password'));
    fireEvent.changeText(screen.getByLabelText('Current vault password'), 'hunter22');
    await act(async () => fireEvent.press(screen.getByLabelText('Turn off')));
    fireEvent.press(screen.getByLabelText('Close'));
    expect(screen.getByLabelText('Current vault password')).toBeTruthy();
    await act(async () => finish({ ok: true, waitMs: 0, warning: 'Autofill still asks for it.' }));
    expect(vaultMock.actions.showStatusMessage).toHaveBeenCalledWith({
      tone: 'error',
      text: 'Autofill still asks for it.',
    });
  });
});
