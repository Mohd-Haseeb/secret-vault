import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Appearance, AppState, StyleSheet, useColorScheme } from 'react-native';
import { getSystemPalettes, TonalPalettes } from '../modules/system-colors';
import { materialYouThemes } from './materialYou';
import { ColorScheme, Theme, themes } from './theme';

/**
 * Light / dark theming.
 *
 * - `useTheme()` gives the current `Theme` (`colors`, `textStyles`, `scheme`, `dark`).
 * - `makeStyles((t) => ({ ... }))` replaces a module-level `StyleSheet.create`; it
 *   returns a hook whose styles are built once per theme and cached.
 * - `useAppearance()` reads and sets the user's choices (Settings → Appearance).
 * - On Android 12+ the colours come from the wallpaper (src/materialYou.ts) unless
 *   turned off; elsewhere they are the brand palettes.
 *
 * The choice is applied with `Appearance.setColorScheme`, so native UI (Android
 * Alert dialogs via values-night, the keyboard, iOS system sheets) follows the
 * app, not only React views.
 */

/** Settings → Appearance. `system` follows the device. */
export type AppearancePreference = 'system' | 'light' | 'dark';

const APPEARANCE_KEY = 'ui.appearance';
/** 'off' once the user goes back to the Secret Vault colours; on by default. */
const WALLPAPER_KEY = 'ui.wallpaperColors';

// Without a provider (unit tests, isolated renders) everything is dark, the original look.
const ThemeContext = createContext<Theme>(themes.dark);
/** Both schemes of the palette in use, for `ForcedTheme`. */
const ThemeSetContext = createContext<Record<ColorScheme, Theme>>(themes);

type AppearanceContextValue = {
  preference: AppearancePreference;
  setPreference: (preference: AppearancePreference) => void;
  /** This phone can colour the app from its wallpaper (Android 12+). */
  wallpaperAvailable: boolean;
  wallpaperColors: boolean;
  setWallpaperColors: (on: boolean) => void;
};

const AppearanceContext = createContext<AppearanceContextValue>({
  preference: 'system',
  setPreference: () => undefined,
  wallpaperAvailable: false,
  wallpaperColors: true,
  setWallpaperColors: () => undefined,
});

function isPreference(value: unknown): value is AppearancePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

type Choices = { preference: AppearancePreference; wallpaperColors: boolean };

async function read(key: string): Promise<string | null> {
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

async function loadChoices(): Promise<Choices> {
  const [preference, wallpaper] = await Promise.all([read(APPEARANCE_KEY), read(WALLPAPER_KEY)]);
  return {
    preference: isPreference(preference) ? preference : 'system',
    wallpaperColors: wallpaper !== 'off',
  };
}

/** The wallpaper palettes, re-read on each return to the app (that's when they can have changed). */
function useWallpaperPalettes(): TonalPalettes | null {
  // Synchronous, so the first frame already has the right colours.
  const [palettes, setPalettes] = useState(getSystemPalettes);
  const supported = palettes !== null;
  useEffect(() => {
    if (!supported) return undefined;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      const next = getSystemPalettes();
      if (!next) return;
      // Same colours keep the same object, so nothing is rebuilt or re-rendered.
      setPalettes((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    });
    return () => subscription.remove();
  }, [supported]);
  return palettes;
}

function applyToNative(preference: AppearancePreference) {
  try {
    Appearance.setColorScheme(preference === 'system' ? 'auto' : preference);
  } catch {
    // Older runtimes without the override: React views still follow the choice.
  }
}

/** The scheme to draw: the explicit choice, else the device's, else dark (the brand default). */
export function resolveScheme(
  preference: AppearancePreference,
  system: string | null | undefined,
): ColorScheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return system === 'light' ? 'light' : 'dark';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [choices, setChoices] = useState<Choices | null>(null);
  const system = useColorScheme();
  const palettes = useWallpaperPalettes();

  useEffect(() => {
    let cancelled = false;
    void loadChoices().then((stored) => {
      if (cancelled) return;
      if (stored.preference !== 'system') applyToNative(stored.preference);
      setChoices(stored);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setPreference = useCallback((next: AppearancePreference) => {
    applyToNative(next);
    setChoices((current) => current && { ...current, preference: next });
    void AsyncStorage.setItem(APPEARANCE_KEY, next).catch(() => undefined);
  }, []);

  const setWallpaperColors = useCallback((on: boolean) => {
    setChoices((current) => current && { ...current, wallpaperColors: on });
    void AsyncStorage.setItem(WALLPAPER_KEY, on ? 'on' : 'off').catch(() => undefined);
  }, []);

  const preference = choices?.preference ?? 'system';
  const wallpaperColors = choices?.wallpaperColors ?? true;
  const scheme = resolveScheme(preference, system);
  const set = useMemo(
    () => (palettes && wallpaperColors ? materialYouThemes(palettes) : themes),
    [palettes, wallpaperColors],
  );
  const wallpaperAvailable = palettes !== null;
  const appearance = useMemo(
    () => ({ preference, setPreference, wallpaperAvailable, wallpaperColors, setWallpaperColors }),
    [preference, setPreference, wallpaperAvailable, wallpaperColors, setWallpaperColors],
  );

  // Wait for the stored choices (two small AsyncStorage reads, behind the splash
  // screen) so a forced light/dark or the brand colours don't flash something else first.
  if (choices === null) return null;

  return (
    <AppearanceContext.Provider value={appearance}>
      <ThemeSetContext.Provider value={set}>
        <ThemeContext.Provider value={set[scheme]}>{children}</ThemeContext.Provider>
      </ThemeSetContext.Provider>
    </AppearanceContext.Provider>
  );
}

/**
 * Forces one scheme for a subtree whatever the app's choice, e.g. controls drawn
 * over the camera preview, which is dark in both themes.
 */
export function ForcedTheme({ scheme, children }: { scheme: ColorScheme; children: ReactNode }) {
  const set = useContext(ThemeSetContext);
  return <ThemeContext.Provider value={set[scheme]}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}

export function useAppearance(): AppearanceContextValue {
  return useContext(AppearanceContext);
}

/**
 * Theme-aware `StyleSheet.create`. Declare at module level, call the returned
 * hook in the component:
 *
 *   const useStyles = makeStyles(({ colors, textStyles }) => ({
 *     title: { ...textStyles.title, color: colors.accent },
 *   }));
 *   function Thing() { const styles = useStyles(); ... }
 *
 * Styles are created once per theme (scheme and palette) and reused by every instance.
 */
/** What `StyleSheet.create` accepts (named style objects). */
type NamedStyles = Parameters<typeof StyleSheet.create>[0];

export function makeStyles<S extends NamedStyles>(
  factory: (theme: Theme) => S & NamedStyles,
): () => Readonly<S> {
  // Keyed by the theme object: a new wallpaper palette is a new theme, and old ones are collected.
  const cache = new WeakMap<Theme, Readonly<S>>();
  return function useStyles(): Readonly<S> {
    const theme = useTheme();
    const cached = cache.get(theme);
    if (cached) return cached;
    const styles = StyleSheet.create(factory(theme));
    cache.set(theme, styles);
    return styles;
  };
}
