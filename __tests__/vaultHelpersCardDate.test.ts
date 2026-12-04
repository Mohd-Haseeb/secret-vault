import { formatAbsoluteDate, formatCardNumber } from '../src/vault/vaultHelpers';

describe('formatCardNumber', () => {
  it('groups 16 digits in fours', () => {
    expect(formatCardNumber('4111111111111111')).toBe('4111 1111 1111 1111');
  });
  it('normalises spaces and dashes', () => {
    expect(formatCardNumber('4111-1111 11111111')).toBe('4111 1111 1111 1111');
  });
  it('groups 15-digit Amex as 4-6-5', () => {
    expect(formatCardNumber('378282246310005')).toBe('3782 822463 10005');
  });
  it('handles short and partial numbers', () => {
    expect(formatCardNumber('123456')).toBe('1234 56');
    expect(formatCardNumber('1234')).toBe('1234');
  });
  it('returns non-numeric values unchanged', () => {
    expect(formatCardNumber('abcd 1234')).toBe('abcd 1234');
    expect(formatCardNumber('')).toBe('');
  });
});

describe('formatAbsoluteDate', () => {
  it('contains the year and a month name, not a numeric d/m/y', () => {
    const out = formatAbsoluteDate('2026-12-03T12:00:00.000Z');
    expect(out).toContain('2026');
    expect(out).toMatch(/Dec/);
  });
  it('returns empty for missing or invalid input', () => {
    expect(formatAbsoluteDate(undefined)).toBe('');
    expect(formatAbsoluteDate('nope')).toBe('');
  });
});
