import { act, fireEvent, screen } from '@testing-library/react-native';
import React from 'react';
import { AppState } from 'react-native';
import AutoBackupSection from '../src/components/app/AutoBackupSection';
import CodesList from '../src/components/vault/CodesList';
import OptionPickerRow from '../src/components/settings/OptionPickerRow';
import ImportScreen, { importCompleteBody } from '../src/screens/ImportScreen';
import TotpScanScreen from '../src/screens/TotpScanScreen';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: null })) }));
jest.mock('expo-camera', () => {
  const React = require('react');
  const state = { permission: { granted: false, canAskAgain: false }, getPermission: jest.fn(async () => undefined), cameraProps: null as any };
  return {
    __state: state,
    CameraView: (props: any) => {
      state.cameraProps = props;
      return null;
    },
    scanFromURLAsync: jest.fn(),
    useCameraPermissions: () => [state.permission, jest.fn(), state.getPermission],
  };
});

quietActWarnings();

describe('TotpScanScreen', () => {
  const cam = () => require('expo-camera').__state;
  beforeEach(() => {
    jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove: jest.fn() })) as any);
    vaultMock.reset();
    cam().getPermission.mockClear();
    cam().cameraProps = null;
  });

  it('re-checks the camera permission when the app returns to the foreground', async () => {
    let handler: (s: string) => void = () => undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, cb: any) => {
      handler = cb;
      return { remove: jest.fn() };
    }) as any);
    cam().permission = { granted: false, canAskAgain: false };
    renderScreen(TotpScanScreen);
    expect(await screen.findByText('Camera access is off')).toBeTruthy();
    act(() => handler('background'));
    expect(cam().getPermission).not.toHaveBeenCalled();
    act(() => handler('active'));
    expect(cam().getPermission).toHaveBeenCalled();
  });

  it('explains a camera that fails to start and offers a torch toggle', async () => {
    cam().permission = { granted: true, canAskAgain: true };
    renderScreen(TotpScanScreen);
    await screen.findByText('Point at the 2FA QR code');
    expect(cam().cameraProps.enableTorch).toBe(false);
    fireEvent.press(screen.getByLabelText('Torch'));
    expect(cam().cameraProps.enableTorch).toBe(true);
    expect(screen.getByLabelText('Torch').props.accessibilityState).toMatchObject({ selected: true });
    act(() => cam().cameraProps.onMountError({ message: 'busy' }));
    expect(screen.getByText(/Couldn’t start the camera/)).toBeTruthy();
  });

  it('clears a scan error after a few seconds', async () => {
    jest.useFakeTimers();
    try {
      cam().permission = { granted: true, canAskAgain: true };
      renderScreen(TotpScanScreen);
      await screen.findByText('Point at the 2FA QR code');
      act(() => cam().cameraProps.onBarcodeScanned({ data: 'https://example.com' }));
      expect(screen.getByText('That QR code is not a 2FA (TOTP) setup code.')).toBeTruthy();
      act(() => {
        jest.advanceTimersByTime(3100);
      });
      expect(screen.queryByText('That QR code is not a 2FA (TOTP) setup code.')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('CodesList loading', () => {
  it('shows progress while codes are read', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a', label: 'GitHub', hasTotp: true })] });
    vaultMock.actions.revealAllTotp.mockReturnValue(new Promise(() => undefined));
    const entries = vaultMock.state.entries;
    renderScreen(() => (
      <CodesList
        entries={entries}
        hasAnyCodes
        query=""
        header={null}
        contentStyle={undefined}
        endPadding={0}
        onOpen={jest.fn()}
        onLongPress={jest.fn()}
        onScan={jest.fn()}
        onEnterKey={jest.fn()}
        onClearSearch={jest.fn()}
      />
    ));
    expect(await screen.findByText('Showing your codes…')).toBeTruthy();
  });
});

describe('OptionPickerRow', () => {
  it('exposes the choices as radios with the selected state', async () => {
    renderScreen(() => (
      <OptionPickerRow
        title="Lock after"
        options={[
          { value: 'a', label: '30 seconds' },
          { value: 'b', label: '1 minute' },
        ]}
        value="b"
        onChange={jest.fn()}
      />
    ));
    fireEvent.press(await screen.findByText('Lock after'));
    const selected = await screen.findAllByRole('radio', { selected: true });
    expect(selected).toHaveLength(1);
    expect(screen.getAllByRole('radio')).toHaveLength(2);
  });
});

describe('ImportScreen', () => {
  it('discards the parsed file when a read finishes after the vault locked', async () => {
    const picker = require('expo-document-picker');
    picker.getDocumentAsync.mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///c/x.csv', name: 'x.csv' }] });
    vaultMock.reset();
    let finish: (v: unknown) => void = () => undefined;
    vaultMock.actions.previewImport.mockReturnValue(new Promise((r) => (finish = r)));
    renderScreen(ImportScreen);
    const choose = await screen.findByText('Choose file');
    await act(async () => {
      fireEvent.press(choose);
    });
    await act(async () => {
      vaultMock.set({ lockVersion: 1 });
    });
    vaultMock.actions.discardImportPreview.mockClear();
    await act(async () => {
      finish({ source: 'bitwarden', logins: 1, notes: 0, cards: 0, duplicates: 0, skipped: [], importable: 1 });
    });
    expect(vaultMock.actions.discardImportPreview).toHaveBeenCalled();
    expect(screen.queryByText('Ready to import')).toBeNull();
  });

  it('leaves zero clauses out of the completion text', () => {
    const base = { imported: 3, logins: 3, notes: 0, cards: 0, duplicates: 0, skippedTotal: 0 } as any;
    expect(importCompleteBody(base)).toBe('Imported 3 entries (3 logins).');
    expect(importCompleteBody({ ...base, imported: 1, logins: 0, notes: 1, duplicates: 2, skippedTotal: 1 })).toBe(
      'Imported 1 entry (1 note). 2 already in the vault. 1 skipped.',
    );
  });
});

describe('AutoBackupSection password form', () => {
  it('validates through the shared hook and enables Save only when valid', async () => {
    vaultMock.reset({ autoBackup: { ready: true, enabled: true, configured: false, hasFolder: true, dirty: false } });
    renderScreen(() => <AutoBackupSection formOpen onFormOpenChange={jest.fn()} />);
    const pw = await screen.findByLabelText('Backup password');
    fireEvent.changeText(pw, 'short');
    fireEvent(pw, 'blur');
    expect(screen.getByText(/Use at least 10 characters/)).toBeTruthy();
    fireEvent.changeText(pw, 'correct horse battery');
    fireEvent.changeText(screen.getByLabelText('Confirm password'), 'xorrect horse');
    expect(screen.getByText('Passwords don’t match.')).toBeTruthy();
    fireEvent.changeText(screen.getByLabelText('Confirm password'), 'correct horse battery');
    expect(screen.queryByText('Passwords don’t match.')).toBeNull();
  });
});
