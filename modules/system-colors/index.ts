import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

/**
 * JS API for the local `system-colors` Expo module (Android 12+): the wallpaper's tonal
 * palettes. Returns null on older Android, iOS, web, Expo Go and in Jest.
 */

/** 13 `#rrggbb` shades, lightest first: Android 0, 10, 50, 100, 200 … 900, 1000 (black). */
export type TonalPalette = readonly string[];

export type TonalPalettes = {
  accent1: TonalPalette;
  accent2: TonalPalette;
  accent3: TonalPalette;
  neutral1: TonalPalette;
  neutral2: TonalPalette;
};

type NativeSystemColors = { getTonalPalettes(): TonalPalettes | null };

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<NativeSystemColors>('SystemColors') : null;

const NAMES = ['accent1', 'accent2', 'accent3', 'neutral1', 'neutral2'] as const;

export function getSystemPalettes(): TonalPalettes | null {
  try {
    const palettes = native?.getTonalPalettes();
    if (!palettes) return null;
    const complete = NAMES.every(
      (name) =>
        palettes[name]?.length === 13 && palettes[name].every((c) => /^#[0-9a-f]{6}$/i.test(c)),
    );
    return complete ? palettes : null;
  } catch {
    return null;
  }
}
