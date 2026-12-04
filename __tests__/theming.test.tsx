import { resolveScheme } from '../src/theming';
import { themes } from '../src/theme';

describe('resolveScheme', () => {
  it('uses an explicit choice whatever the device says', () => {
    expect(resolveScheme('light', 'dark')).toBe('light');
    expect(resolveScheme('dark', 'light')).toBe('dark');
  });

  it('follows the device for "system"', () => {
    expect(resolveScheme('system', 'light')).toBe('light');
    expect(resolveScheme('system', 'dark')).toBe('dark');
  });

  it('falls back to dark when the device reports nothing', () => {
    expect(resolveScheme('system', null)).toBe('dark');
    expect(resolveScheme('system', undefined)).toBe('dark');
    expect(resolveScheme('system', 'unspecified')).toBe('dark');
  });
});

describe('themes', () => {
  it('has the same tokens in both schemes', () => {
    expect(Object.keys(themes.light.colors).sort()).toEqual(Object.keys(themes.dark.colors).sort());
    expect(Object.keys(themes.light.textStyles).sort()).toEqual(Object.keys(themes.dark.textStyles).sort());
  });

  it('marks dark correctly', () => {
    expect(themes.dark.dark).toBe(true);
    expect(themes.light.dark).toBe(false);
  });
});
