import { Platform } from 'react-native';

export type ColorScheme = 'dark' | 'light';

/** Dark palette (the original look). Keys are the theme's colour tokens; see docs/DESIGN.md. */
const darkColors = {
  background: '#06111f',
  surface: '#0d1b2f',
  surfaceRaised: '#19263b',
  /** Faint hairlines and separators only (decorative, ~1.3-1.6:1). */
  border: '#243754',
  /**
   * Edges of interactive controls (text fields, unselected chips, segmented
   * track, outlined buttons): at least 3:1 against background, surface and
   * surfaceRaised (WCAG 1.4.11). See the contrast test.
   */
  outline: '#5a759f',
  borderSubtle: 'rgba(255, 255, 255, 0.12)',
  text: '#f7fbff',
  textSoft: '#dde7f6',
  textMuted: '#a7b7cf',
  textFaint: '#8497b3',
  placeholder: '#7f90aa',
  /** Primary action fill, selected state, and accent glyphs. */
  accent: '#d5ff5f',
  /** Text and icons on an `accent` fill. */
  onAccent: '#1b2a03',
  success: '#9be58f',
  successBg: '#17301f',
  error: '#ff8ea1',
  errorBg: '#35161f',
  info: '#8fc2ff',
  infoBg: '#14283f',
  warning: '#f4d58a',
  warningBg: '#2e2614',
  infoBorder: 'rgba(143, 194, 255, 0.25)',
  successBorder: 'rgba(155, 229, 143, 0.25)',
  warningBorder: 'rgba(244, 213, 138, 0.25)',
  dangerBorder: '#4a2738',
  codeBg: '#0a1220',
  codeBorder: '#1c2a41',
  /** Dimmed backdrop behind sheets and over the camera preview. */
  scrim: 'rgba(2, 6, 12, 0.6)',
  /** Accent tints: icon rings, selected chips, selected rows. */
  accentTintSubtle: 'rgba(213, 255, 95, 0.07)',
  accentTint: 'rgba(213, 255, 95, 0.1)',
  accentTintStrong: 'rgba(213, 255, 95, 0.16)',
  /** Border of an accent-tinted ring. */
  accentTintBorder: 'rgba(213, 255, 95, 0.3)',
  /** Pressed-state overlay on rows; the stronger one for icon buttons. */
  pressedOverlay: 'rgba(255, 255, 255, 0.05)',
  pressedOverlayStrong: 'rgba(255, 255, 255, 0.1)',
  /** Android ripple on rows and chips. */
  ripple: 'rgba(255, 255, 255, 0.08)',
  /** Translucent glass fallback (Android, older iOS) and its hairline. */
  glass: 'rgba(22, 34, 54, 0.72)',
  glassBorder: 'rgba(255, 255, 255, 0.16)',
  /** Liquid Glass tint for floating surfaces (toasts). */
  glassTint: 'rgba(13, 27, 47, 0.6)',
  /** Letter on a coloured monogram avatar. */
  onAvatar: '#0b1220',
};

export type ThemeColors = { readonly [K in keyof typeof darkColors]: string };

/**
 * Light palette. Same tokens and the same contrast rules (checked in
 * __tests__/themeContrast.test.ts). The brand lime can't carry text or icons
 * on white, so light uses a deep lime-green accent with white on it.
 */
const lightColors: ThemeColors = {
  background: '#f3f5f9',
  surface: '#ffffff',
  surfaceRaised: '#e8edf4',
  border: '#d6dde7',
  outline: '#748196',
  borderSubtle: 'rgba(14, 26, 43, 0.12)',
  text: '#0e1a2b',
  textSoft: '#24344b',
  textMuted: '#4b5a70',
  textFaint: '#5d6b80',
  placeholder: '#5d6b80',
  accent: '#426f00',
  onAccent: '#ffffff',
  success: '#1d7336',
  successBg: '#e2f3e5',
  error: '#b8243c',
  errorBg: '#fce7eb',
  info: '#1c5aa6',
  infoBg: '#e4eefb',
  warning: '#835400',
  warningBg: '#fbf0d6',
  infoBorder: 'rgba(28, 90, 166, 0.25)',
  successBorder: 'rgba(29, 115, 54, 0.25)',
  warningBorder: 'rgba(131, 84, 0, 0.25)',
  dangerBorder: '#f1c4cd',
  codeBg: '#eef1f6',
  codeBorder: '#d6dde7',
  scrim: 'rgba(10, 20, 35, 0.4)',
  accentTintSubtle: 'rgba(66, 111, 0, 0.07)',
  accentTint: 'rgba(66, 111, 0, 0.1)',
  accentTintStrong: 'rgba(66, 111, 0, 0.16)',
  accentTintBorder: 'rgba(66, 111, 0, 0.35)',
  pressedOverlay: 'rgba(14, 26, 43, 0.05)',
  pressedOverlayStrong: 'rgba(14, 26, 43, 0.1)',
  ripple: 'rgba(14, 26, 43, 0.1)',
  glass: 'rgba(255, 255, 255, 0.82)',
  glassBorder: 'rgba(14, 26, 43, 0.12)',
  glassTint: 'rgba(255, 255, 255, 0.6)',
  onAvatar: '#0b1220',
};

export const palettes: Record<ColorScheme, ThemeColors> = { dark: darkColors, light: lightColors };

export const monoFont = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
}) as string;

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28 } as const;

export const radii = { sm: 12, md: 16, lg: 22, xl: 28, pill: 999 } as const;

/**
 * Text styles (see docs/DESIGN.md). Use these instead of ad-hoc font sizes so
 * every screen shares one hierarchy. All scale with the system font size.
 */
function createTextStyles(colors: ThemeColors) {
  return {
    largeTitle: { fontSize: 30, lineHeight: 36, fontWeight: '800', color: colors.text },
    title: { fontSize: 22, lineHeight: 28, fontWeight: '800', color: colors.text },
    headline: { fontSize: 17, lineHeight: 22, fontWeight: '700', color: colors.text },
    body: { fontSize: 16, lineHeight: 22, fontWeight: '400', color: colors.text },
    callout: { fontSize: 15, lineHeight: 20, fontWeight: '500', color: colors.textSoft },
    subhead: { fontSize: 14, lineHeight: 19, fontWeight: '400', color: colors.textMuted },
    footnote: { fontSize: 13, lineHeight: 18, fontWeight: '400', color: colors.textMuted },
    caption: { fontSize: 12, lineHeight: 16, fontWeight: '600', color: colors.textFaint },
    /** Buttons, FAB, banner actions, segmented tabs. */
    label: { fontSize: 15, lineHeight: 20, fontWeight: '700', color: colors.text },
    /** Chips, badges, compact actions. */
    labelSmall: { fontSize: 13, lineHeight: 18, fontWeight: '700', color: colors.textSoft },
    sectionHeader: {
      fontSize: 13,
      lineHeight: 18,
      fontWeight: '700',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.textMuted,
    },
    mono: { fontSize: 17, lineHeight: 24, fontFamily: monoFont, color: colors.text },
  } as const;
}

export type TextStyles = ReturnType<typeof createTextStyles>;

/** Everything that changes with light/dark. Read it with `useTheme()` (src/theming.tsx). */
export type Theme = {
  scheme: ColorScheme;
  dark: boolean;
  colors: ThemeColors;
  textStyles: TextStyles;
};

export function createTheme(scheme: ColorScheme, colors: ThemeColors): Theme {
  return { scheme, dark: scheme === 'dark', colors, textStyles: createTextStyles(colors) };
}

/** The Secret Vault (brand) themes. Android 12+ can swap in wallpaper colours: src/materialYou.ts. */
export const themes: Record<ColorScheme, Theme> = {
  dark: createTheme('dark', darkColors),
  light: createTheme('light', lightColors),
};

/** Standard layout metrics (8 pt grid). */
export const layout = {
  /** Horizontal screen padding. */
  gutter: 16,
  /** Gap between grouped sections. */
  sectionGap: 24,
  /** Minimum height of a list row. */
  rowHeight: 56,
  /** Left inset of row separators when a row has a leading icon. */
  separatorInset: 60,
  /** Max content width on tablets / desktop windows. */
  maxContentWidth: 720,
} as const;

/** Material 3 Expressive segmented tiles (grouped rows): shape shared by Section and list rows. */
export const tile = {
  /** Corners on the outside of the group (first tile's top, last tile's bottom). */
  outerRadius: 24,
  /** Corners between tiles. */
  innerRadius: 6,
  /** Space between tiles. */
  gap: 2,
} as const;

export const MIN_TOUCH = 48;
export const touchHitSlop = { top: 8, bottom: 8, left: 8, right: 8 } as const;

/** Monogram backgrounds; `onAvatar` must stay readable on each of them. */
export const avatarPalette = [
  '#5b8def', '#e0766b', '#4fb99f', '#c58af0', '#e3a64b', '#5cb8e6', '#d96ba0', '#8fb84e',
];

/** Deterministic avatar colour from a label. */
export function avatarColor(label: string): string {
  let hash = 0;
  for (let i = 0; i < label.length; i += 1) {
    hash = (hash * 31 + label.charCodeAt(i)) | 0;
  }
  return avatarPalette[Math.abs(hash) % avatarPalette.length];
}

export function monogram(label: string): string {
  const trimmed = label.trim();
  return trimmed ? Array.from(trimmed)[0].toUpperCase() : '?';
}

function channel(value: number): number {
  const v = value / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an opaque `#rrggbb` colour. */
export function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`Expected #rrggbb, got ${hex}`);
  const n = parseInt(match[1], 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** WCAG contrast ratio (1-21) between two opaque `#rrggbb` colours. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
