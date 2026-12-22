import { act, fireEvent, screen } from '@testing-library/react-native';
import { getSystemPalettes } from '../modules/system-colors';
import SettingsScreen from '../src/screens/SettingsScreen';
import { renderScreen } from './support/renderScreen';
import { vaultMock } from './support/vaultMock';
import { quietActWarnings } from './support/quietAct';

jest.mock('../src/vault/VaultProvider', () => require('./support/vaultMock').vaultProviderMock);
jest.mock('../modules/system-colors', () => ({ getSystemPalettes: jest.fn(() => null) }));

quietActWarnings();

const shades = Array.from({ length: 13 }, () => '#808080');

beforeEach(() => vaultMock.reset());

describe('Settings → Appearance wallpaper colours', () => {
  it('has no switch where the phone has no wallpaper palette', async () => {
    renderScreen(SettingsScreen);
    expect(await screen.findByText('Appearance')).toBeTruthy();
    expect(screen.queryByText('Use wallpaper colours')).toBeNull();
    await act(async () => {});
  });

  it('is on by default and can be turned off', async () => {
    jest.mocked(getSystemPalettes).mockReturnValue({
      accent1: shades,
      accent2: shades,
      accent3: shades,
      neutral1: shades,
      neutral2: shades,
    });
    renderScreen(SettingsScreen);
    const toggle = await screen.findByRole('switch', { name: /Use wallpaper colours/ });
    expect(toggle.props.accessibilityState.checked).toBe(true);
    await act(async () => {
      fireEvent.press(toggle);
    });
    expect(
      screen.getByRole('switch', { name: /Use wallpaper colours/ }).props.accessibilityState.checked,
    ).toBe(false);
  });
});
