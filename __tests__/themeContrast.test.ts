import { avatarColor, contrastRatio, palettes, relativeLuminance, ThemeColors } from '../src/theme';

describe('contrast helpers', () => {
  it('matches the WCAG reference values', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#ffffff')).toBeCloseTo(1, 5);
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#777777', '#777777')).toBe(1);
  });

  it('rejects colours it cannot measure', () => {
    expect(() => relativeLuminance('rgba(0,0,0,0.5)')).toThrow();
  });
});

// avatarColor() picks from a fixed palette; sample many labels to collect all of it.
const avatarColors = Array.from(new Set(Array.from({ length: 400 }, (_, i) => avatarColor(`label-${i}`))));

describe.each(Object.entries(palettes) as [string, ThemeColors][])('%s theme contrast', (_scheme, colors) => {
  const surfaces = {
    background: colors.background,
    surface: colors.surface,
    surfaceRaised: colors.surfaceRaised,
  };

  it.each(Object.entries(surfaces))('control outlines reach 3:1 on %s', (_name, bg) => {
    expect(contrastRatio(colors.outline, bg)).toBeGreaterThanOrEqual(3);
  });

  it.each(Object.entries(surfaces))('body and muted text reach 4.5:1 on %s', (_name, bg) => {
    for (const fg of [colors.text, colors.textSoft, colors.textMuted, colors.textFaint, colors.placeholder]) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(Object.entries(surfaces))('accent and status colours reach 3:1 as icons on %s', (_name, bg) => {
    for (const fg of [colors.accent, colors.success, colors.error, colors.info, colors.warning]) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(Object.entries(surfaces))('accent and status colours reach 4.5:1 as text on %s', (_name, bg) => {
    // Tertiary buttons, error/helper text and status labels draw text in these colours.
    for (const fg of [colors.accent, colors.success, colors.error, colors.info, colors.warning]) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps the unselected switch outline visible against its track and the row', () => {
    // Switch off state: textFaint border and thumb on a surfaceRaised track, over surface/background.
    expect(contrastRatio(colors.textFaint, colors.surfaceRaised)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(colors.textFaint, colors.surface)).toBeGreaterThanOrEqual(3);
  });

  it('keeps the letter on a monogram avatar readable on every avatar colour', () => {
    for (const bg of avatarColors) expect(contrastRatio(colors.onAvatar, bg)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the primary button label readable', () => {
    expect(contrastRatio(colors.onAccent, colors.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps status text readable on its own background', () => {
    expect(contrastRatio(colors.success, colors.successBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.error, colors.errorBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.info, colors.infoBg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.warning, colors.warningBg)).toBeGreaterThanOrEqual(4.5);
  });
});
