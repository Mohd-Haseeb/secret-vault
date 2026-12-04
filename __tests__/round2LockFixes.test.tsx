import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, Linking, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import VaultLockOverlay from '../src/components/VaultLockOverlay';
import { useConfirm } from '../src/components/ui';
import PasswordGeneratorScreen from '../src/screens/PasswordGeneratorScreen';
import SecretDetailScreen from '../src/screens/SecretDetailScreen';
import SecretEditorScreen from '../src/screens/SecretEditorScreen';
import { ThemeProvider } from '../src/theming';
import { renderScreen } from './support/renderScreen';
import { quietActWarnings } from './support/quietAct';
import { makeEntry, vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const metrics = {
  frame: { x: 0, y: 0, width: 400, height: 800 },
  insets: { top: 0, left: 0, right: 0, bottom: 0 },
};
const themed = (node: React.ReactElement) =>
  render(
    <SafeAreaProvider initialMetrics={metrics}>
      <ThemeProvider>{node}</ThemeProvider>
    </SafeAreaProvider>,
  );

afterEach(() => jest.restoreAllMocks());

describe('VaultLockOverlay', () => {
  it('shows a failed unlock and offers Try again; busy blocks a second unlock', async () => {
    vaultMock.reset({ sessionLocked: true, supportsRuntimeDeviceAuth: true });
    let finish: () => void = () => undefined;
    vaultMock.actions.unlockVault.mockImplementation(() => new Promise<void>((r) => (finish = r)));
    themed(<VaultLockOverlay />);
    expect(await screen.findByLabelText('Unlock')).toBeTruthy();
    expect(screen.queryByText(/Authentication failed/)).toBeNull();

    fireEvent.press(screen.getByLabelText('Unlock'));
    fireEvent.press(screen.getByLabelText('Unlock'));
    expect(vaultMock.actions.unlockVault).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
    });

    act(() =>
      vaultMock.set({ statusMessage: { tone: 'error', text: 'Authentication failed. Try again.' } }),
    );
    expect(screen.getByText('Authentication failed. Try again.')).toBeTruthy();
    expect(screen.getByLabelText('Try again')).toBeTruthy();
  });

  it('stays silent when the status is not an error (cancel)', async () => {
    vaultMock.reset({ sessionLocked: true, statusMessage: null });
    themed(<VaultLockOverlay />);
    expect(await screen.findByLabelText('Unlock')).toBeTruthy();
    expect(screen.queryByLabelText('Try again')).toBeNull();
  });
});

describe('useConfirm actions', () => {
  const Harness: React.FC<{ a: () => void; b: () => void }> = ({ a, b }) => {
    const confirm = useConfirm();
    return (
      <Text
        onPress={() =>
          confirm({
            title: 'Repair?',
            actions: [
              { text: 'One', onPress: a },
              { text: 'Two', destructive: true, onPress: b },
            ],
          })
        }
      >
        go
      </Text>
    );
  };

  it('offers several actions and ignores them after a lock', async () => {
    vaultMock.reset();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const a = jest.fn();
    const b = jest.fn();
    themed(<Harness a={a} b={b} />);
    fireEvent.press(await screen.findByText('go'));
    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    expect(buttons.map((x) => x.text)).toEqual(['Cancel', 'One', 'Two']);
    buttons[1].onPress?.();
    expect(a).toHaveBeenCalledTimes(1);
    act(() => vaultMock.set({ lockVersion: 1 }));
    buttons[2].onPress?.();
    expect(b).not.toHaveBeenCalled();
  });
});

describe('PasswordGeneratorScreen', () => {
  it('copies through the vault copy action, never the plain clipboard', async () => {
    vaultMock.reset();
    vaultMock.actions.copyText.mockResolvedValue(true);
    renderScreen(PasswordGeneratorScreen);
    fireEvent.press(await screen.findByLabelText('Copy', { exact: false }));
    await act(async () => undefined);
    expect(vaultMock.actions.copyText).toHaveBeenCalledWith(expect.any(String), 'Password');
  });
});

describe('SecretDetailScreen dialogs', () => {
  it('keeps the entry name out of the delete dialog and reports a failed website open', async () => {
    vaultMock.reset({
      entries: [makeEntry({ id: 'gh', label: 'GitHub', kind: 'login', username: 'me', websites: ['github.com'] } as any)],
    });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    renderScreen(SecretDetailScreen, { secretID: 'gh' });
    await screen.findByText('GitHub');
    fireEvent.press(screen.getByLabelText('Delete login'));
    expect(JSON.stringify(alert.mock.calls[0].slice(0, 2))).not.toContain('GitHub');
    fireEvent.press(screen.getByLabelText('Open github.com', { exact: false }));
    await act(async () => undefined);
    expect(vaultMock.actions.showStatusMessage).toHaveBeenCalledWith(
      expect.objectContaining({ tone: 'error', text: expect.stringContaining('open that website') }),
    );
  });
});

describe('SecretEditorScreen lock', () => {
  it('drops typed secrets on lock and closes after unlock with a notice', async () => {
    vaultMock.reset();
    renderScreen(SecretEditorScreen, { kind: 'login' });
    fireEvent.changeText(await screen.findByLabelText('Name'), 'GitHub');
    fireEvent.changeText(screen.getByLabelText('Password'), 'hunter2-hunter2');
    act(() => vaultMock.set({ sessionLocked: true, lockVersion: 1 }));
    expect(screen.queryByDisplayValue('hunter2-hunter2')).toBeNull();
    expect(screen.queryByDisplayValue('GitHub')).toBeNull();
    act(() => vaultMock.set({ sessionLocked: false }));
    expect(vaultMock.actions.showStatusMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: expect.stringContaining('Editing was closed') }),
    );
  });
});
