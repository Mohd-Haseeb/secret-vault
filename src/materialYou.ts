import type { TonalPalettes } from '../modules/system-colors';
import {
  avatarPalette,
  ColorScheme,
  contrastRatio,
  createTheme,
  palettes,
  relativeLuminance,
  Theme,
  ThemeColors,
} from './theme';

/**
 * Material You (Android 12+): the wallpaper's tonal palettes mapped onto our colour tokens.
 *
 * Wallpapers are arbitrary, so tones are only the starting point: every surface is kept dark
 * (or light) enough and every foreground is pushed toward white (or black) until it meets the
 * same ratios as the brand palettes (__tests__/materialYou.test.ts). Status colours keep their
 * brand hues so they keep their meaning; only their tints follow the wallpaper.
 */

/** Index into a palette, named by Material tone (Android’s 0 is tone 100, 1000 is tone 0). */
const T = { t99: 1, t95: 2, t90: 3, t80: 4, t70: 5, t60: 6, t50: 7, t40: 8, t30: 9, t20: 10, t10: 11, t0: 12 } as const;

const WHITE = '#ffffff';
const BLACK = '#000000';

/** Luminance limits of a surface: beyond them no foreground could reach its ratio comfortably. */
const DARK_SURFACE_MAX = 0.028;
const LIGHT_SURFACE_MIN = 0.78;

function channels(hex: string): number[] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Linear mix of two `#rrggbb` colours (`t` = 0 gives `a`, 1 gives `b`). */
function mix(a: string, b: string, t: number): string {
  const from = channels(a);
  const to = channels(b);
  return `#${from.map((v, i) => Math.round(v + (to[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}

function alpha(hex: string, opacity: number): string {
  return `rgba(${channels(hex).join(', ')}, ${opacity})`;
}

/** `colour`, moved toward `target` only as far as `ok` needs. */
function shift(colour: string, target: string, ok: (c: string) => boolean): string {
  for (let step = 0; step < 25; step += 1) {
    const next = mix(colour, target, step / 25);
    if (ok(next)) return next;
  }
  return target;
}

export function materialYouColors(p: TonalPalettes, scheme: ColorScheme): ThemeColors {
  const dark = scheme === 'dark';
  const brand = palettes[scheme];
  const { accent1: a1, neutral1: n1, neutral2: n2 } = p;
  /** Where foregrounds go for more contrast, and where surfaces go. */
  const far = dark ? WHITE : BLACK;
  const near = dark ? BLACK : WHITE;

  const surfaceTone = (colour: string) =>
    shift(colour, near, (c) =>
      dark ? relativeLuminance(c) <= DARK_SURFACE_MAX : relativeLuminance(c) >= LIGHT_SURFACE_MIN,
    );
  const background = surfaceTone(dark ? mix(n1[T.t0], n1[T.t10], 0.6) : n1[T.t95]);
  const surface = surfaceTone(dark ? mix(n1[T.t10], n1[T.t20], 0.2) : n1[T.t99]);
  const surfaceRaised = surfaceTone(
    dark ? mix(n1[T.t10], n1[T.t20], 0.7) : mix(n1[T.t95], n1[T.t90], 0.5),
  );
  const surfaces = [background, surface, surfaceRaised];

  const on = (colour: string, backgrounds: readonly string[], ratio: number, target = far) =>
    shift(colour, target, (c) => backgrounds.every((bg) => contrastRatio(c, bg) >= ratio));
  const text = (colour: string) => on(colour, surfaces, 4.5);

  const accent = text(a1[dark ? T.t80 : T.t40]);
  const status = (colour: string) => {
    const fg = text(colour);
    const bg = shift(mix(surface, fg, dark ? 0.14 : 0.12), near, (c) => contrastRatio(fg, c) >= 4.5);
    return { fg, bg, border: alpha(fg, 0.25) };
  };
  const success = status(brand.success);
  const error = status(brand.error);
  const info = status(brand.info);
  const warning = status(brand.warning);

  const ink = dark ? WHITE : n1[T.t10];
  const codeBg = surfaceTone(dark ? mix(n1[T.t0], n1[T.t10], 0.8) : mix(n1[T.t95], n1[T.t90], 0.2));

  return {
    background,
    surface,
    surfaceRaised,
    border: mix(n2[dark ? T.t20 : T.t90], n2[dark ? T.t30 : T.t80], 0.4),
    outline: on(n2[T.t50], surfaces, 3),
    borderSubtle: alpha(ink, 0.12),
    text: text(n1[dark ? T.t95 : T.t10]),
    textSoft: text(n1[dark ? T.t90 : T.t20]),
    textMuted: text(n2[dark ? T.t80 : T.t30]),
    textFaint: text(n2[dark ? T.t70 : T.t40]),
    placeholder: text(n2[dark ? T.t60 : T.t40]),
    accent,
    onAccent: on(dark ? a1[T.t20] : WHITE, [accent], 4.5, near),
    success: success.fg,
    successBg: success.bg,
    error: error.fg,
    errorBg: error.bg,
    info: info.fg,
    infoBg: info.bg,
    warning: warning.fg,
    warningBg: warning.bg,
    infoBorder: info.border,
    successBorder: success.border,
    warningBorder: warning.border,
    dangerBorder: mix(error.bg, error.fg, 0.2),
    codeBg,
    codeBorder: mix(n1[dark ? T.t20 : T.t90], n2[dark ? T.t30 : T.t80], 0.3),
    scrim: alpha(mix(n1[T.t0], n1[T.t10], 0.6), dark ? 0.6 : 0.4),
    accentTintSubtle: alpha(accent, 0.07),
    accentTint: alpha(accent, 0.1),
    accentTintStrong: alpha(accent, 0.16),
    accentTintBorder: alpha(accent, dark ? 0.3 : 0.35),
    pressedOverlay: alpha(ink, 0.05),
    pressedOverlayStrong: alpha(ink, 0.1),
    ripple: alpha(ink, dark ? 0.08 : 0.1),
    glass: alpha(dark ? surfaceRaised : surface, dark ? 0.72 : 0.82),
    glassBorder: alpha(ink, dark ? 0.16 : 0.12),
    glassTint: alpha(surface, 0.6),
    // The avatar backgrounds are fixed, so the letter only takes the wallpaper’s darkest tint.
    onAvatar: on(n1[T.t10], avatarPalette, 4.5, BLACK),
  };
}

export function materialYouThemes(p: TonalPalettes): Record<ColorScheme, Theme> {
  return {
    dark: createTheme('dark', materialYouColors(p, 'dark')),
    light: createTheme('light', materialYouColors(p, 'light')),
  };
}
