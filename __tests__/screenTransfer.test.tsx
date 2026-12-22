import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, AppState, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import EmergencySheetScreen from '../src/screens/EmergencySheetScreen';
import MovePhoneScreen from '../src/screens/MovePhoneScreen';
import TotpImportScreen from '../src/screens/TotpImportScreen';
import TotpScanScreen from '../src/screens/TotpScanScreen';
import { ThemeProvider } from '../src/theming';
import { addMigrationPayload, clearImportSession, readImportSession } from '../src/vault/totpImportSession';
import { parseMigrationUri } from '../src/vault/totpMigration';
import { exportUri } from './support/migrationBytes';
import { quietActWarnings } from './support/quietAct';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('expo-crypto', () => require('./support/expoCryptoMock'));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn(async () => ({ canceled: true, assets: null })) }));
jest.mock('expo-clipboard', () => ({ getStringAsync: jest.fn(async () => ''), setStringAsync: jest.fn(async () => true) }));
jest.mock('expo-sharing', () => ({ isAvailableAsync: jest.fn(async () => true), shareAsync: jest.fn(async () => undefined) }));
jest.mock('expo-print', () => ({
  printAsync: jest.fn(async () => undefined),
  printToFileAsync: jest.fn(async () => ({ uri: 'file:///cache/Print/x.pdf' })),
}));
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  deleteAsync: jest.fn(async () => undefined),
  moveAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-camera', () => {
  const state = { cameraProps: null as any };
  return {
    __state: state,
    CameraView: (props: any) => {
      state.cameraProps = props;
      return null;
    },
    scanFromURLAsync: jest.fn(async () => []),
    useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn(), jest.fn(async () => undefined)],
  };
});

quietActWarnings();

const cam = () => require('expo-camera').__state;
const scan = (data: string) =>
  act(() => {
    cam().cameraProps.onBarcodeScanned({ data });
  });

function renderWithNav(Screen: React.ComponentType<any>, params?: object) {
  let nav: any;
  const Wrapped = (props: any) => {
    nav = props.navigation;
    return <Screen {...props} />;
  };
  return { ...renderScreen(Wrapped, params), getNav: () => nav };
}

const part = (index: number, name: string, size = 2) =>
  exportUri([{ name, issuer: name }], { size, index, id: 42 });

beforeEach(() => {
  jest.spyOn(AppState, 'addEventListener').mockImplementation((() => ({ remove: jest.fn() })) as any);
  vaultMock.reset();
  clearImportSession();
  cam().cameraProps = null;
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe('TotpScanScreen import mode', () => {
  it('counts the parts, ignores repeats, rejects another export and goes on when complete', async () => {
    jest.useFakeTimers();
    const { getNav } = renderWithNav(TotpScanScreen, { mode: 'import' });
    expect(await screen.findByText('Scan the export codes')).toBeTruthy();
    const replace = jest.spyOn(getNav(), 'replace').mockImplementation(() => undefined);
    expect(screen.queryByText('Enter key manually')).toBeNull();

    scan(part(1, 'Beta'));
    scan(part(1, 'Beta'));
    expect(screen.getByText('1 of 2 scanned')).toBeTruthy();
    expect(screen.getByText('Continue with 1 account')).toBeTruthy();

    scan(exportUri([{ name: 'x' }], { size: 2, index: 0, id: 7 }));
    expect(screen.getByText(/from a different export/)).toBeTruthy();
    expect(readImportSession().accounts).toHaveLength(1);

    scan(part(0, 'Alpha'));
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(replace).toHaveBeenCalledWith('TotpImport');
    expect(readImportSession().accounts.map((a) => a.issuer)).toEqual(['Alpha', 'Beta']);
  });

  it('takes ordinary codes, and drops everything on lock', async () => {
    renderWithNav(TotpScanScreen, { mode: 'import' });
    await screen.findByText('Scan the export codes');
    scan('otpauth://totp/A:a?secret=JBSWY3DPEHPK3PXP');
    scan('otpauth://totp/B:b?secret=JBSWY3DPEHPK3PXP');
    expect(screen.getByText('2 accounts scanned')).toBeTruthy();
    act(() => vaultMock.set({ sessionLocked: true, lockVersion: 1 }));
    expect(readImportSession().accounts).toEqual([]);
  });

  it('drops the scanned accounts when the flow is left', async () => {
    const { unmount } = renderWithNav(TotpScanScreen, { mode: 'import' });
    await screen.findByText('Scan the export codes');
    scan(part(0, 'Alpha'));
    unmount();
    expect(readImportSession().accounts).toEqual([]);
  });
});

describe('TotpScanScreen from the editor with an export', () => {
  it('uses a single-account export like a setup code', async () => {
    jest.useFakeTimers();
    const { getNav } = renderWithNav(TotpScanScreen);
    await screen.findByText('Point at the 2FA QR code');
    const popTo = jest.spyOn(getNav(), 'popTo').mockImplementation(() => undefined);
    scan(exportUri([{ name: 'alice', issuer: 'GitHub' }]));
    act(() => {
      jest.advanceTimersByTime(500);
    });
    expect(popTo).toHaveBeenCalledWith(
      'SecretEditor',
      { scannedTotp: 'otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP&issuer=GitHub&algorithm=SHA1&digits=6&period=30' },
      { merge: true },
    );
  });

  it('offers the import when the export also has an account it can’t use', async () => {
    const { getNav } = renderWithNav(TotpScanScreen);
    await screen.findByText('Point at the 2FA QR code');
    const popTo = jest.spyOn(getNav(), 'popTo').mockImplementation(() => undefined);
    scan(exportUri([{ name: 'alice', issuer: 'GitHub' }, { name: 'counter', issuer: 'Bank', type: 1 }]));
    expect(screen.getByText(/holds 2 accounts/)).toBeTruthy();
    expect(popTo).not.toHaveBeenCalled();
  });

  it('explains a larger export and goes to the import flow without the editor', async () => {
    const Stack = createNativeStackNavigator<any>();
    let state: any;
    render(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 400, height: 800 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <ThemeProvider>
          <NavigationContainer
            initialState={{ index: 2, routes: [{ name: 'VaultList' }, { name: 'SecretEditor' }, { name: 'TotpScan' }] }}
            onStateChange={(next) => {
              state = next;
            }}
          >
            <Stack.Navigator screenOptions={{ headerShown: false }}>
              <Stack.Screen name="VaultList">{() => <Text>list</Text>}</Stack.Screen>
              <Stack.Screen name="SecretEditor">{() => <Text>editor</Text>}</Stack.Screen>
              <Stack.Screen name="TotpScan" component={TotpScanScreen} />
            </Stack.Navigator>
          </NavigationContainer>
        </ThemeProvider>
      </SafeAreaProvider>,
    );
    await screen.findByText('Point at the 2FA QR code');
    scan(exportUri([{ name: 'a' }, { name: 'b' }]));
    expect(screen.getByText(/This code holds 2 accounts/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByText('Import accounts'));
    });
    expect(state.routes.map((r: any) => r.name)).toEqual(['VaultList', 'TotpScan']);
    expect(state.routes[1].params).toEqual({ mode: 'import' });
    expect(screen.getByText('Scan the export codes')).toBeTruthy();
  });
});

describe('TotpImportScreen', () => {
  const load = () =>
    addMigrationPayload(
      parseMigrationUri(
        exportUri([
          { name: 'alice', issuer: 'GitHub' },
          { name: 'bob', issuer: 'Slack' },
          { name: 'old', type: 1 },
        ]),
      )!,
    );

  it('lists where each account goes, never its secret, and imports the chosen ones', async () => {
    load();
    vaultMock.reset({
      entries: [
        makeEntry({ id: 'gh', label: 'GitHub', kind: 'login', username: 'alice' }),
        makeEntry({ id: 'sl', label: 'Slack', kind: 'login', username: 'bob', hasTotp: true }),
      ],
    });
    vaultMock.actions.importTotpAccounts.mockResolvedValue({ created: 0, updated: 1 });
    renderScreen(TotpImportScreen);
    expect(await screen.findByText(/Add to GitHub/)).toBeTruthy();
    expect(screen.getByText(/Slack already has a code\. Not imported\./)).toBeTruthy();
    expect(screen.getByText('Counter-based (HOTP) codes aren’t supported')).toBeTruthy();
    expect(JSON.stringify(screen.toJSON())).not.toContain('JBSWY3DPEHPK3PXP');

    await act(async () => {
      fireEvent.press(screen.getByText('Import 1 code'));
    });
    expect(vaultMock.actions.importTotpAccounts).toHaveBeenCalledWith([
      expect.objectContaining({ targetId: 'gh' }),
    ]);
    expect(screen.getByText('Added 1 code')).toBeTruthy();
    expect(screen.getByText('Check a code first')).toBeTruthy();
    expect(readImportSession().accounts).toEqual([]);
  });

  it('asks before replacing a code, and can switch a row to a new entry', async () => {
    load();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    vaultMock.reset({ entries: [makeEntry({ id: 'sl', label: 'Slack', kind: 'login', hasTotp: true })] });
    renderScreen(TotpImportScreen);
    const box = await screen.findByLabelText('Import Slack, bob');
    await act(async () => {
      fireEvent.press(box);
    });
    expect(screen.getByText(/Replace the code on Slack/)).toBeTruthy();
    fireEvent.press(screen.getByText('Import 2 codes'));
    expect(alert).toHaveBeenCalledWith('Replace existing codes?', expect.any(String), expect.any(Array));
    expect(vaultMock.actions.importTotpAccounts).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.press(screen.getByText(/Replace the code on Slack/));
    });
    const newEntry = await screen.findByText('New entry', { includeHiddenElements: true });
    await act(async () => {
      fireEvent.press(newEntry);
    });
    expect(screen.queryByText(/Replace the code on Slack/)).toBeNull();
  });

  it('forgets the accounts when the vault locks', async () => {
    load();
    renderScreen(TotpImportScreen);
    expect(await screen.findByText('Import 2 codes')).toBeTruthy();
    act(() => vaultMock.set({ lockVersion: 1 }));
    expect(screen.getByText('Nothing to import')).toBeTruthy();
    expect(readImportSession().accounts).toEqual([]);
  });
});

describe('MovePhoneScreen', () => {
  it('asks which phone this is', async () => {
    renderScreen(MovePhoneScreen);
    expect(await screen.findByText('My old phone')).toBeTruthy();
    expect(screen.getByText('My new phone')).toBeTruthy();
  });

  it('old phone: makes a file with a generated code, keeps it until the screen closes, forgets the code on lock', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
    vaultMock.actions.exportBackup.mockResolvedValue('file:///cache/move.svbackup');
    renderScreen(MovePhoneScreen, { role: 'old' });
    const make = await screen.findByText('Make transfer file');
    await act(async () => {
      fireEvent.press(make);
    });
    const password = vaultMock.actions.exportBackup.mock.calls[0][0] as string;
    const words = password.split(' ');
    expect(words).toHaveLength(6);
    expect(screen.getByLabelText(`Transfer code: ${words.join(', ')}`)).toBeTruthy();
    expect(require('expo-sharing').shareAsync).toHaveBeenCalledWith('file:///cache/move.svbackup', expect.anything());
    expect(vaultMock.actions.noteLeavingApp).toHaveBeenCalled();
    // The other phone may still be about to fetch the file, also after a lock clears the code.
    expect(vaultMock.actions.discardExportedBackup).not.toHaveBeenCalled();

    act(() => vaultMock.set({ lockVersion: 1 }));
    expect(screen.queryByText('Transfer code')).toBeNull();
    expect(vaultMock.actions.discardExportedBackup).not.toHaveBeenCalled();

    // A new file replaces the old one; leaving removes the last one.
    await act(async () => {
      fireEvent.press(screen.getByText('Make transfer file'));
    });
    expect(vaultMock.actions.discardExportedBackup).toHaveBeenCalledTimes(1);
    screen.unmount();
    expect(vaultMock.actions.discardExportedBackup).toHaveBeenCalledTimes(2);
    expect(vaultMock.actions.discardExportedBackup).toHaveBeenLastCalledWith('file:///cache/move.svbackup');
  });

  it('old phone: removes a file that could not be shared', async () => {
    vaultMock.reset({ entries: [makeEntry({ id: 'a' })] });
    vaultMock.actions.exportBackup.mockResolvedValue('file:///cache/move.svbackup');
    require('expo-sharing').shareAsync.mockRejectedValueOnce(new Error('no app'));
    renderScreen(MovePhoneScreen, { role: 'old' });
    const make = await screen.findByText('Make transfer file');
    await act(async () => {
      fireEvent.press(make);
    });
    expect(screen.getByText('The file couldn’t be shared. Try again.')).toBeTruthy();
    expect(screen.queryByText('Transfer code')).toBeNull();
    expect(vaultMock.actions.discardExportedBackup).toHaveBeenCalledTimes(1);
  });

  it('new phone: forgives how the code is typed and then lists what didn’t move', async () => {
    require('expo-document-picker').getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/move.svbackup', name: 'move.svbackup' }],
    });
    vaultMock.actions.importBackup.mockResolvedValueOnce({
      imported: 3,
      skippedExisting: 0,
      renamed: 0,
      filesFailed: 0,
      filesOverLimit: 0,
    });
    renderScreen(MovePhoneScreen, { role: 'new' });
    const choose = await screen.findByText('Choose transfer file');
    await act(async () => {
      fireEvent.press(choose);
    });
    const typed = 'Apple-Banana Cherry  delta echo fox';
    fireEvent.changeText(screen.getByLabelText('Transfer code'), typed);
    await act(async () => {
      fireEvent.press(screen.getByText('Restore my vault'));
    });
    expect(vaultMock.actions.importBackup.mock.calls).toEqual([
      // As typed second: an ordinary password can look like a code.
      ['file:///cache/move.svbackup', 'apple banana cherry delta echo fox', typed],
    ]);
    expect(screen.getByText('Delete the transfer file')).toBeTruthy();
    expect(screen.getByText('Your vault is here')).toBeTruthy();
    expect(screen.getByText('Vault password')).toBeTruthy();
    expect(screen.getByText('Automatic backups')).toBeTruthy();
    expect(screen.getByText('Passkeys come along')).toBeTruthy();
    expect(vaultMock.actions.discardExportedBackup).toHaveBeenCalledWith('file:///cache/move.svbackup');
  });
});

describe('MovePhoneScreen with files left out', () => {
  it('says so and doesn’t suggest deleting the transfer file', async () => {
    require('expo-document-picker').getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ uri: 'file:///cache/move.svbackup', name: 'move.svbackup' }],
    });
    vaultMock.actions.importBackup.mockResolvedValueOnce({
      imported: 3,
      skippedExisting: 0,
      renamed: 0,
      filesFailed: 1,
      filesOverLimit: 1,
      entriesDamaged: 1,
    });
    renderScreen(MovePhoneScreen, { role: 'new' });
    const choose = await screen.findByText('Choose transfer file');
    await act(async () => {
      fireEvent.press(choose);
    });
    fireEvent.changeText(screen.getByLabelText('Transfer code'), 'a plain password');
    await act(async () => {
      fireEvent.press(screen.getByText('Restore my vault'));
    });
    expect(vaultMock.actions.importBackup.mock.calls).toEqual([
      ['file:///cache/move.svbackup', 'a plain password'],
    ]);
    expect(screen.getByText('2 attached files are missing')).toBeTruthy();
    expect(screen.getByText('1 entry couldn’t be moved')).toBeTruthy();
    expect(screen.queryByText('Delete the transfer file')).toBeNull();
  });
});

describe('EmergencySheetScreen', () => {
  it('previews the page, prints it and saves a PDF', async () => {
    vaultMock.reset({
      vaultGate: { password: 'on', biometrics: 'off', biometricsAvailable: false },
      autoBackup: { folderLabel: 'Documents › Backups' },
      entries: [makeEntry({ id: 'a', label: 'Very Private Site' })],
    });
    renderScreen(EmergencySheetScreen);
    expect(await screen.findByText('Vault password (to open the app)')).toBeTruthy();
    expect(screen.getByText(/Documents › Backups/)).toBeTruthy();

    const Print = require('expo-print');
    await act(async () => {
      fireEvent.press(screen.getByText('Print'));
    });
    const html = Print.printAsync.mock.calls[0][0].html as string;
    expect(html).toContain('Documents › Backups');
    expect(html).not.toContain('Very Private Site');
    expect(vaultMock.actions.noteLeavingApp).toHaveBeenCalled();

    await act(async () => {
      fireEvent.press(screen.getByText('Save or share PDF'));
    });
    expect(require('expo-sharing').shareAsync).toHaveBeenCalledWith(
      'file:///cache/Secret-Vault-emergency-sheet.pdf',
      expect.objectContaining({ mimeType: 'application/pdf' }),
    );
  });
});
