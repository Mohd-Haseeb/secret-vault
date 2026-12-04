import AsyncStorage from '@react-native-async-storage/async-storage';
import React, { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Appearance, StyleSheet, useColorScheme } from 'react-native';
import { ColorScheme, Theme, themes } from './theme';

/**
 * Light / dark theming.
 *
 * - `useTheme()` gives the current `Theme` (`colors`, `textStyles`, `scheme`, `dark`).
 * - `makeStyles((t) => ({ ... }))` replaces a module-level `StyleSheet.create`; it
 *   returns a hook whose styles are built once per scheme and cached.
 * - `useAppearance()` reads and sets the user's choice (Settings → Appearance).
 *
 * The choice is applied with `Appearance.setColorScheme`, so native UI (Android
 * Alert dialogs via values-night, the keyboard, iOS system sheets) follows the
 * app, not only React views.
 */

/** Settings → Appearance. `system` follows the device. */
export type AppearancePreference = 'system' | 'light' | 'dark';

const APPEARANCE_KEY = 'ui.appearance';

// Without a provider (unit tests, isolated renders) everything is dark, the original look.
const ThemeContext = createContext<Theme>(themes.dark);

type AppearanceContextValue = {
  preference: AppearancePreference;
  setPreference: (preference: AppearancePreference) => void;
};

const AppearanceContext = createContext<AppearanceContextValue>({
  preference: 'system',
  setPreference: () => undefined,
});

function isPreference(value: unknown): value is AppearancePreference {
  return value === 'system' || value === 'light' || value === 'dark';
}

async function loadPreference(): Promise<AppearancePreference> {
  try {
    const raw = await AsyncStorage.getItem(APPEARANCE_KEY);
    return isPreference(raw) ? raw : 'system';
  } catch {
    return 'system';
  }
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
  const [preference, setPreferenceState] = useState<AppearancePreference | null>(null);
  const system = useColorScheme();

  useEffect(() => {
    let cancelled = false;
    void loadPreference().then((stored) => {
      if (cancelled) return;
      if (stored !== 'system') applyToNative(stored);
      setPreferenceState(stored);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const setPreference = useCallback((next: AppearancePreference) => {
    applyToNative(next);
    setPreferenceState(next);
    void AsyncStorage.setItem(APPEARANCE_KEY, next).catch(() => undefined);
  }, []);

  const scheme = resolveScheme(preference ?? 'system', system);
  const appearance = useMemo(
    () => ({ preference: preference ?? 'system', setPreference }),
    [preference, setPreference],
  );

  // Wait for the stored choice (one small AsyncStorage read, behind the splash
  // screen) so a forced light/dark doesn't flash the other scheme first.
  if (preference === null) return null;

  return (
    <AppearanceContext.Provider value={appearance}>
      <ThemeContext.Provider value={themes[scheme]}>{children}</ThemeContext.Provider>
    </AppearanceContext.Provider>
  );
}

/**
 * Forces one scheme for a subtree whatever the app's choice, e.g. controls drawn
 * over the camera preview, which is dark in both themes.
 */
export function ForcedTheme({ scheme, children }: { scheme: ColorScheme; children: ReactNode }) {
  return <ThemeContext.Provider value={themes[scheme]}>{children}</ThemeContext.Provider>;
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
 * Styles are created once per scheme and reused by every instance.
 */
/** What `StyleSheet.create` accepts (named style objects). */
type NamedStyles = Parameters<typeof StyleSheet.create>[0];

export function makeStyles<S extends NamedStyles>(
  factory: (theme: Theme) => S & NamedStyles,
): () => Readonly<S> {
  const cache = new Map<ColorScheme, Readonly<S>>();
  return function useStyles(): Readonly<S> {
    const theme = useTheme();
    const cached = cache.get(theme.scheme);
    if (cached) return cached;
    const styles = StyleSheet.create(factory(theme));
    cache.set(theme.scheme, styles);
    return styles;
  };
}
