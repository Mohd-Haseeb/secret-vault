import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, screen } from '@testing-library/react-native';
import React from 'react';
import { Platform } from 'react-native';
import VaultListScreen from '../src/screens/VaultListScreen';
import { TotpParams } from '../src/types';
import { renderScreen } from './support/renderScreen';
import { makeEntry, vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);

quietActWarnings();

const realOS = Platform.OS;

const totpParams: TotpParams = {
  secret: 'JBSWY3DPEHPK3PXP',
  algorithm: 'SHA1',
  digits: 6,
  period: 30,
  issuer: 'GitHub',
  account: 'alice',
};

function renderVaultList(onSetOptions?: (opts: any) => void) {
  const Wrapped = (props: any) => {
    const nav = React.useMemo(() => {
      if (!onSetOptions) return props.navigation;
      return {
        ...props.navigation,
        setOptions: (opts: any) => {
          onSetOptions(opts);
          return props.navigation.setOptions(opts);
        },
      };
    }, [props.navigation]);
    return <VaultListScreen {...props} navigation={nav} />;
  };
  return renderScreen(Wrapped, undefined, 'VaultList');
}

afterEach(async () => {
  (Platform as { OS: string }).OS = realOS;
  await AsyncStorage.clear();
});

describe('CodesList / 2FA codes view on VaultListScreen', () => {
  beforeEach(() => {
    // Use Android so VaultModeSwitch is always rendered inline in the search bar regardless of stack header config
    (Platform as { OS: string }).OS = 'android';
  });

  it('shows empty state when switching to 2FA codes with no hasTotp entries', async () => {
    vaultMock.reset({
      entries: [makeEntry({ id: 'a', label: 'Plain Login', kind: 'login', hasTotp: false })],
    });
    renderVaultList();
    await screen.findByText('Plain Login');

    await act(async () => {
      fireEvent.press(screen.getAllByRole('tab', { name: '2FA codes' })[0]);
    });

    expect(await screen.findByText('No 2FA codes yet')).toBeTruthy();
  });

  it('reveals 6-digit codes via revealAllTotp, copies via copyTotpValue, and clears on lockVersion increment', async () => {
    const entry = makeEntry({
      id: 'gh',
      label: 'GitHub',
      kind: 'login',
      username: 'alice',
      hasTotp: true,
    });
    vaultMock.reset({ entries: [entry] });
    vaultMock.actions.revealAllTotp
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ gh: totpParams });
    vaultMock.actions.copyTotpValue.mockResolvedValue(true);

    renderVaultList();
    await screen.findByText('GitHub');

    // Switch to 2FA codes; initial auto-reveal returns null -> shows "Show codes" button
    await act(async () => {
      fireEvent.press(screen.getAllByRole('tab', { name: '2FA codes' })[0]);
    });
    expect(vaultMock.actions.revealAllTotp).toHaveBeenCalledTimes(1);
    const showBtn = await screen.findByText('Show codes');

    // Tap to reveal codes
    await act(async () => {
      fireEvent.press(showBtn);
    });
    expect(vaultMock.actions.revealAllTotp).toHaveBeenCalledTimes(2);

    // Formatted 6-digit code ("123 456") is rendered (TotpCodeDisplay marks inner text no-hide-descendants since parent row speaks it)
    expect(await screen.findByText(/^\d{3} \d{3}$/, { includeHiddenElements: true })).toBeTruthy();

    // Tapping row copies via copyTotpValue
    await act(async () => {
      fireEvent.press(screen.getByText('GitHub'));
    });
    expect(vaultMock.actions.copyTotpValue).toHaveBeenCalledWith('gh', totpParams);

    // Incrementing lockVersion (+ locking) clears revealed codes immediately
    act(() => {
      vaultMock.set({ lockVersion: 1, sessionLocked: true });
    });
    expect(screen.queryByText(/^\d{3} \d{3}$/, { includeHiddenElements: true })).toBeNull();
  });
});

describe('Android compact M3 search bar on VaultListScreen', () => {
  it('sets headerShown: false, renders mode switch & Settings inline, and filters entries on typing', async () => {
    (Platform as { OS: string }).OS = 'android';
    vaultMock.reset({
      entries: [
        makeEntry({ id: 'gh', label: 'GitHub', kind: 'login', username: 'octocat' }),
        makeEntry({ id: 'bk', label: 'Bank', kind: 'login', username: 'me' }),
      ],
    });

    const optionCalls: any[] = [];
    renderVaultList((opts) => optionCalls.push(opts));

    await screen.findByText('GitHub');
    expect(optionCalls.some((o) => o.headerShown === false)).toBe(true);

    // Inline controls inside the compact Android M3 search bar (index 0 is topBar; RNSScreenStackHeaderConfig also mounts headerLeft/Right)
    expect(screen.UNSAFE_getAllByProps({ accessibilityRole: 'tablist' }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByRole('tab', { name: 'Passwords' })[0]).toBeTruthy();
    expect(screen.getAllByRole('tab', { name: '2FA codes' })[0]).toBeTruthy();
    expect(screen.getAllByLabelText('Settings')[0]).toBeTruthy();

    const searchInput = screen.getByLabelText('Search secrets');
    fireEvent.changeText(searchInput, 'git');
    await act(async () => {});

    expect(screen.getByText('GitHub')).toBeTruthy();
    expect(screen.queryByText('Bank')).toBeNull();
  });
});
