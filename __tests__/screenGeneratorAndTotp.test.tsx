import { act, fireEvent, screen } from '@testing-library/react-native';
import React from 'react';
import { AppState } from 'react-native';
import PasswordGeneratorScreen from '../src/screens/PasswordGeneratorScreen';
import TotpScanScreen from '../src/screens/TotpScanScreen';
import { renderScreen } from './support/renderScreen';
import { vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: null })) }));
jest.mock('expo-camera', () => {
  const state = {
    permission: { granted: false, canAskAgain: true } as { granted: boolean; canAskAgain: boolean } | null,
    requestPermission: jest.fn(async () => ({ granted: false })),
    getPermission: jest.fn(async () => undefined),
    cameraProps: null as any,
  };
  return {
    __state: state,
    CameraView: (props: any) => {
      state.cameraProps = props;
      return null;
    },
    scanFromURLAsync: jest.fn(async () => []),
    useCameraPermissions: () => [state.permission, state.requestPermission, state.getPermission],
  };
});

quietActWarnings();

function renderWithNav(Screen: React.ComponentType<any>, params?: object, name = 'Screen') {
  let nav: any;
  const Wrapped = (props: any) => {
    nav = props.navigation;
    return <Screen {...props} />;
  };
  const utils = renderScreen(Wrapped, params, name);
  return { ...utils, getNav: () => nav };
}

describe('PasswordGeneratorScreen', () => {
  beforeEach(() => {
    vaultMock.reset();
  });

  it('renders a generated password, switches to Passphrase, copies, and saves as new login', async () => {
    vaultMock.actions.copyText.mockResolvedValue(true);
    const { getNav } = renderWithNav(PasswordGeneratorScreen, undefined, 'PasswordGenerator');

    const pwEl = await screen.findByLabelText(/^Generated password:/);
    expect(pwEl).toBeTruthy();

    // Switch to Passphrase mode
    fireEvent.press(screen.getByLabelText('Passphrase of words'));
    expect(await screen.findByLabelText(/^Generated passphrase:/)).toBeTruthy();
    expect(screen.getByText(/bits of entropy/)).toBeTruthy();

    const passphraseLabel = screen.getByLabelText(/^Generated passphrase:/).props.accessibilityLabel as string;
    const generated = passphraseLabel.replace(/^Generated passphrase:\s*/, '');
    expect(generated.length).toBeGreaterThan(0);

    // Copy calls copyText
    await act(async () => {
      fireEvent.press(screen.getByText('Copy'));
    });
    expect(vaultMock.actions.copyText).toHaveBeenCalledWith(generated, 'Password');
    expect(await screen.findByText('Copied')).toBeTruthy();

    // Save as new login navigates to SecretEditor with prefilled secret
    const navigateSpy = jest.spyOn(getNav(), 'navigate').mockImplementation(() => undefined);
    fireEvent.press(screen.getByText('Save as new login'));
    expect(navigateSpy).toHaveBeenCalledWith('SecretEditor', {
      draft: expect.objectContaining({
        kind: 'login',
        secret: generated,
      }),
    });
  });
});

describe('TotpScanScreen', () => {
  const cam = () => require('expo-camera').__state;

  beforeEach(() => {
    jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove: jest.fn() })) as any);
    vaultMock.reset();
    cam().permission = { granted: false, canAskAgain: true };
    cam().cameraProps = null;
    cam().getPermission.mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('shows permission prompt when not granted and supports "Enter key manually" fallback', async () => {
    cam().permission = { granted: false, canAskAgain: true };
    const { getNav } = renderWithNav(TotpScanScreen, undefined, 'TotpScan');

    expect(await screen.findByText('Allow camera access')).toBeTruthy();
    const popToSpy = jest.spyOn(getNav(), 'popTo').mockImplementation(() => undefined);

    fireEvent.press(screen.getByText('Enter key manually'));
    expect(popToSpy).toHaveBeenCalledWith('SecretEditor', { totpManual: true }, { merge: true });
  });

  it('accepts a valid otpauth QR payload and navigates back with scannedTotp', async () => {
    jest.useFakeTimers();
    cam().permission = { granted: true, canAskAgain: true };
    const { getNav } = renderWithNav(TotpScanScreen, undefined, 'TotpScan');
    await screen.findByText('Point at the 2FA QR code');

    const popToSpy = jest.spyOn(getNav(), 'popTo').mockImplementation(() => undefined);
    const payload = 'otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP';

    act(() => {
      cam().cameraProps.onBarcodeScanned({ data: payload });
    });

    expect(screen.getByText('Found it')).toBeTruthy();
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(popToSpy).toHaveBeenCalledWith('SecretEditor', { scannedTotp: payload }, { merge: true });
  });

  it('rejects a non-otpauth QR code with an error message', async () => {
    cam().permission = { granted: true, canAskAgain: true };
    const { getNav } = renderWithNav(TotpScanScreen, undefined, 'TotpScan');
    await screen.findByText('Point at the 2FA QR code');

    const popToSpy = jest.spyOn(getNav(), 'popTo').mockImplementation(() => undefined);
    act(() => {
      cam().cameraProps.onBarcodeScanned({ data: 'https://example.com/not-totp' });
    });

    expect(screen.getByText('That QR code is not a 2FA (TOTP) setup code.')).toBeTruthy();
    expect(popToSpy).not.toHaveBeenCalled();
  });
});
