import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React, { useEffect, useState } from 'react';
import { Dimensions, TextInput } from 'react-native';
import {
  RemountOnDisplayChange,
  RemountScreensOnDisplayChange,
} from '../src/components/app/DisplayRemount';
import { vaultMock } from './support/vaultMock';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

const Stack = createNativeStackNavigator<any>();
const mounts: string[] = [];

function TypingScreen({ route }: any) {
  const [text, setText] = useState('');
  useEffect(() => {
    mounts.push(route.name);
  }, [route.name]);
  return <TextInput testID={route.name} value={text} onChangeText={setText} />;
}

const base = { width: 400, height: 800, scale: 2, fontScale: 1 };
const setWindow = (patch: Partial<typeof base>) =>
  act(async () => {
    Dimensions.set({ window: { ...base, ...patch }, screen: { ...base, ...patch } });
  });

async function mount() {
  const ref = createNavigationContainerRef<any>();
  render(
    <NavigationContainer ref={ref}>
      <RemountScreensOnDisplayChange navigationRef={ref as never}>
        <Stack.Navigator>
          <Stack.Screen name="VaultList" component={TypingScreen} />
          <Stack.Screen name="SecretDetail" component={TypingScreen} />
          <Stack.Screen name="SecretEditor" component={TypingScreen} />
        </Stack.Navigator>
      </RemountScreensOnDisplayChange>
    </NavigationContainer>,
  );
  await act(async () => {
    ref.navigate('SecretDetail', { secretID: 'a' });
  });
  return ref;
}

const routes = (ref: any) => ref.getRootState().routes.map((r: any) => [r.name, r.params]);
const count = (name: string) => mounts.filter((m) => m === name).length;

describe('remounting after a display change', () => {
  beforeEach(async () => {
    vaultMock.reset();
    mounts.length = 0;
    await setWindow({});
  });

  it('does nothing for rotation or a resized window', async () => {
    await mount();
    fireEvent.changeText(screen.getByTestId('SecretDetail'), 'typed');
    await setWindow({ width: 800, height: 400 });
    await setWindow({ width: 600 });
    expect(count('SecretDetail')).toBe(1);
    expect(screen.getByTestId('SecretDetail').props.value).toBe('typed');
  });

  it.each([
    ['density', { scale: 3 }],
    ['font size', { fontScale: 1.3 }],
  ])('remounts after a %s change and keeps the same screens', async (_name, patch) => {
    const ref = await mount();
    const before = routes(ref);
    await setWindow(patch);
    expect(count('SecretDetail')).toBe(2);
    expect(routes(ref)).toEqual(before);
    // The new navigator still navigates.
    await act(async () => {
      ref.goBack();
    });
    expect(routes(ref).map(([name]: string[]) => name)).toEqual(['VaultList']);
  });

  it('waits for unlock', async () => {
    const ref = await mount();
    act(() => vaultMock.set({ sessionLocked: true }));
    await setWindow({ fontScale: 1.3 });
    expect(count('SecretDetail')).toBe(1);
    await act(async () => {
      vaultMock.set({ sessionLocked: false });
    });
    expect(count('SecretDetail')).toBe(2);
    expect(routes(ref).map(([name]: string[]) => name)).toEqual(['VaultList', 'SecretDetail']);
  });

  it('waits until a screen with typed input is closed', async () => {
    const ref = await mount();
    await act(async () => {
      ref.navigate('SecretEditor');
    });
    fireEvent.changeText(screen.getByTestId('SecretEditor'), 'half a password');
    await setWindow({ fontScale: 1.3 });
    expect(count('SecretEditor')).toBe(1);
    expect(screen.getByTestId('SecretEditor').props.value).toBe('half a password');
    await act(async () => {
      ref.goBack();
    });
    expect(count('SecretDetail')).toBe(2);
    expect(routes(ref).map(([name]: string[]) => name)).toEqual(['VaultList', 'SecretDetail']);
  });

  it('remounts the lock screen at once', async () => {
    function Probe() {
      useEffect(() => {
        mounts.push('lock');
      }, []);
      return null;
    }
    render(
      <RemountOnDisplayChange>
        <Probe />
      </RemountOnDisplayChange>,
    );
    await setWindow({ width: 800 });
    expect(count('lock')).toBe(1);
    await setWindow({ scale: 3 });
    expect(count('lock')).toBe(2);
  });
});
