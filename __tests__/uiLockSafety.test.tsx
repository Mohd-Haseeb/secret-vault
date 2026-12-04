import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import PendingSaveSheet from '../src/components/app/PendingSaveSheet';
import { TextField, useConfirm } from '../src/components/ui';
import { ThemeProvider } from '../src/theming';
import { quietActWarnings } from './support/quietAct';
import { vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const Harness: React.FC<{ onConfirm: () => void }> = ({ onConfirm }) => {
  const confirm = useConfirm();
  return (
    <Text
      onPress={() => confirm({ title: 'Delete?', message: 'm', confirmText: 'Delete', destructive: true, onConfirm })}
    >
      go
    </Text>
  );
};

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

describe('useConfirm', () => {
  afterEach(() => jest.restoreAllMocks());

  it('runs onConfirm when the vault stayed unlocked', async () => {
    vaultMock.reset();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const onConfirm = jest.fn();
    themed(<Harness onConfirm={onConfirm} />);
    fireEvent.press(await screen.findByText('go'));
    const buttons = alert.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    expect(buttons.map((b) => b.text)).toEqual(['Cancel', 'Delete']);
    buttons[1].onPress?.();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when the vault locked after the dialog opened', async () => {
    vaultMock.reset();
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const onConfirm = jest.fn();
    themed(<Harness onConfirm={onConfirm} />);
    fireEvent.press(await screen.findByText('go'));
    const buttons = alert.mock.calls[0][2] as { onPress?: () => void }[];
    act(() => vaultMock.set({ sessionLocked: true, lockVersion: 1 }));
    act(() => vaultMock.set({ sessionLocked: false }));
    buttons[1].onPress?.();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('TextField secureToggle', () => {
  it('hides a revealed value again when the vault locks', async () => {
    vaultMock.reset();
    themed(<TextField label="PIN" value="1234" onChangeText={() => undefined} secureToggle />);
    fireEvent.press(await screen.findByLabelText('Show PIN'));
    expect(screen.getByLabelText('Hide PIN')).toBeTruthy();
    act(() => vaultMock.set({ lockVersion: 1 }));
    expect(screen.getByLabelText('Show PIN')).toBeTruthy();
  });
});

describe('PendingSaveSheet', () => {
  const pending = { id: 'p1', displayName: 'example.com', username: 'me' };
  const makeRef = (name: string) => {
    const listeners = new Set<() => void>();
    let current = name;
    return {
      ref: {
        isReady: () => true,
        getCurrentRoute: () => ({ name: current }),
        addListener: (_e: string, l: () => void) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        dispatch: jest.fn(),
      } as any,
      go: (next: string) => {
        current = next;
        listeners.forEach((l) => l());
      },
    };
  };

  it('stays hidden over the editor and appears on a neutral screen', async () => {
    vaultMock.reset({ pendingSaves: [pending] });
    vaultMock.actions.findPendingSaveMatch.mockReturnValue(null);
    const nav = makeRef('SecretEditor');
    themed(<PendingSaveSheet navigationRef={nav.ref} />);
    await act(async () => undefined);
    expect(screen.queryByText('Save this login?')).toBeNull();
    act(() => nav.go('Backup'));
    expect(screen.queryByText('Save this login?')).toBeNull();
    act(() => nav.go('VaultList'));
    expect(await screen.findByText('Save this login?')).toBeTruthy();
  });
});
