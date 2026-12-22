import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { AppState, Text } from 'react-native';
import { getSystemPalettes, TonalPalettes } from '../modules/system-colors';
import { materialYouColors } from '../src/materialYou';
import { avatarColor, contrastRatio, palettes, themes, ThemeColors } from '../src/theme';
import { ForcedTheme, makeStyles, ThemeProvider, useAppearance } from '../src/theming';

jest.mock('../modules/system-colors', () => ({ getSystemPalettes: jest.fn(() => null) }));
const systemPalettes = jest.mocked(getSystemPalettes);

// Android's tones (0, 10, 50, 100 … 900, 1000) as HSL lightness: close enough to real palettes.
const LIGHTNESS = [100, 99, 95, 90, 80, 70, 60, 50, 40, 30, 20, 10, 0];

function hsl(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

function wallpaper(hue: number, chroma: number, neutral: number): TonalPalettes {
  const palette = (h: number, s: number) => LIGHTNESS.map((l) => hsl(h, s, l));
  return {
    accent1: palette(hue, chroma),
    accent2: palette(hue, chroma / 3),
    accent3: palette((hue + 60) % 360, chroma / 2),
    neutral1: palette(hue, neutral),
    neutral2: palette(hue, neutral * 2),
  };
}

/** A palette nothing like Android's: every shade is the same, or the order is reversed. */
const flat = (colour: string): TonalPalettes => {
  const p = Array.from({ length: 13 }, () => colour);
  return { accent1: p, accent2: p, accent3: p, neutral1: p, neutral2: p };
};
const reversed = (w: TonalPalettes) =>
  Object.fromEntries(Object.entries(w).map(([k, v]) => [k, [...v].reverse()])) as unknown as TonalPalettes;

const WALLPAPERS: [string, TonalPalettes][] = [
  ['saturated magenta', wallpaper(310, 100, 40)],
  ['grey', wallpaper(0, 0, 0)],
  ['yellow', wallpaper(55, 100, 30)],
  ['blue', wallpaper(225, 90, 20)],
  ['green', wallpaper(130, 70, 12)],
  ['red', wallpaper(355, 85, 12)],
  ['all mid grey', flat('#808080')],
  ['all yellow', flat('#ffff00')],
  ['reversed tones', reversed(wallpaper(200, 60, 10))],
];

const avatarColors = Array.from(new Set(Array.from({ length: 400 }, (_, i) => avatarColor(`label-${i}`))));

describe.each(WALLPAPERS)('%s wallpaper', (_name, tonal) => {
  describe.each(['light', 'dark'] as const)('%s', (scheme) => {
    const colors: ThemeColors = materialYouColors(tonal, scheme);
    const surfaces = [colors.background, colors.surface, colors.surfaceRaised];
    const worst = (fg: string, backgrounds = surfaces) =>
      Math.min(...backgrounds.map((bg) => contrastRatio(fg, bg)));

    it('has every token', () => {
      expect(Object.keys(colors).sort()).toEqual(Object.keys(palettes[scheme]).sort());
      for (const value of Object.values(colors)) {
        expect(value).toMatch(/^(#[0-9a-f]{6}|rgba\(\d+, \d+, \d+, [\d.]+\))$/i);
      }
    });

    it('keeps the brand contrast rules', () => {
      expect(worst(colors.outline)).toBeGreaterThanOrEqual(3);
      for (const fg of [colors.text, colors.textSoft, colors.textMuted, colors.textFaint, colors.placeholder]) {
        expect(worst(fg)).toBeGreaterThanOrEqual(4.5);
      }
      for (const fg of [colors.accent, colors.success, colors.error, colors.info, colors.warning]) {
        expect(worst(fg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.success, colors.successBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.error, colors.errorBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.info, colors.infoBg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(colors.warning, colors.warningBg)).toBeGreaterThanOrEqual(4.5);
      expect(worst(colors.onAvatar, avatarColors)).toBeGreaterThanOrEqual(4.5);
    });
  });
});

it('takes its accent and surfaces from the wallpaper', () => {
  const blue = materialYouColors(wallpaper(225, 90, 20), 'dark');
  const red = materialYouColors(wallpaper(355, 85, 20), 'dark');
  for (const key of ['accent', 'background', 'surface', 'surfaceRaised', 'accentTint'] as const) {
    expect(blue[key]).not.toBe(red[key]);
  }
});

describe('ThemeProvider with wallpaper colours', () => {
  const seen: string[] = [];
  const useStyles = makeStyles(({ colors }) => ({ probe: { color: colors.accent } }));

  function Probe({ id }: { id: string }) {
    const styles = useStyles();
    return <Text testID={id}>{String((styles.probe as { color: string }).color)}</Text>;
  }
  function Controls() {
    const { wallpaperAvailable, setWallpaperColors } = useAppearance();
    return (
      <>
        <Text testID="available">{String(wallpaperAvailable)}</Text>
        <Text onPress={() => setWallpaperColors(false)}>off</Text>
        <Text onPress={() => setWallpaperColors(true)}>on</Text>
      </>
    );
  }
  const text = (id: string) => screen.getByTestId(id).props.children as string;
  const mount = () =>
    render(
      <ThemeProvider>
        <Probe id="app" />
        <ForcedTheme scheme="light">
          <Probe id="forced" />
        </ForcedTheme>
        <Controls />
      </ThemeProvider>,
    );

  let onAppState: ((state: string) => void) | undefined;
  beforeEach(async () => {
    seen.length = 0;
    await AsyncStorage.clear();
    await AsyncStorage.setItem('ui.appearance', 'dark');
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
      onAppState = listener as (state: string) => void;
      return { remove: jest.fn() } as never;
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const blue = wallpaper(225, 90, 20);
  const red = wallpaper(355, 85, 12);

  it('is on by default, can be switched off and on, and remembers it', async () => {
    systemPalettes.mockReturnValue(blue);
    const view = mount();
    await screen.findByTestId('app');
    expect(text('available')).toBe('true');
    expect(text('app')).toBe(materialYouColors(blue, 'dark').accent);
    expect(text('forced')).toBe(materialYouColors(blue, 'light').accent);

    await act(async () => {
      fireEvent.press(screen.getByText('off'));
    });
    // The style cache follows the palette, not only the scheme.
    expect(text('app')).toBe(themes.dark.colors.accent);
    expect(text('forced')).toBe(themes.light.colors.accent);
    expect(await AsyncStorage.getItem('ui.wallpaperColors')).toBe('off');

    view.unmount();
    mount();
    await screen.findByTestId('app');
    expect(text('app')).toBe(themes.dark.colors.accent);
    await act(async () => {
      fireEvent.press(screen.getByText('on'));
    });
    expect(text('app')).toBe(materialYouColors(blue, 'dark').accent);
  });

  it('picks up a new wallpaper when the app returns to the foreground', async () => {
    systemPalettes.mockReturnValue(blue);
    mount();
    await screen.findByTestId('app');
    systemPalettes.mockReturnValue(red);
    act(() => onAppState?.('background'));
    expect(text('app')).toBe(materialYouColors(blue, 'dark').accent);
    act(() => onAppState?.('active'));
    expect(text('app')).toBe(materialYouColors(red, 'dark').accent);
  });

  it('keeps the brand colours where the phone has no wallpaper palette', async () => {
    systemPalettes.mockReturnValue(null);
    mount();
    await screen.findByTestId('app');
    expect(text('available')).toBe('false');
    expect(text('app')).toBe(themes.dark.colors.accent);
  });
});
