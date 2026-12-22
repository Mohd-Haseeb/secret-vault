import { describe, expect, it } from 'vitest';
import { formatTotpCode, generateTotp, parseTotp } from '../src/shared/totp';

// RFC 6238 appendix B test vectors (8 digits).
const SHA1 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SHA256 = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA';
const SHA512 =
  'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA';

describe('totp', () => {
  it.each([
    [SHA1, 'SHA1', 59, '94287082'],
    [SHA1, 'SHA1', 1111111109, '07081804'],
    [SHA1, 'SHA1', 20000000000, '65353130'],
    [SHA256, 'SHA256', 59, '46119246'],
    [SHA256, 'SHA256', 1234567890, '91819424'],
    [SHA512, 'SHA512', 59, '90693936'],
    [SHA512, 'SHA512', 2000000000, '38618901'],
  ] as const)('%s %s at %i', async (secret, algorithm, t, expected) => {
    const { code } = await generateTotp({ secret, algorithm, digits: 8, period: 30 }, t * 1000);
    expect(code).toBe(expected);
  });

  it('parses otpauth URIs like the app', () => {
    expect(parseTotp('otpauth://totp/GitHub:octo?secret=JBSWY3DPEHPK3PXP&issuer=GitHub')).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      issuer: 'GitHub',
      account: 'octo',
    });
    expect(parseTotp('jbsw y3dp ehpk 3pxp')?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(parseTotp('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=9')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5')).toBeNull();
  });

  it('reports the seconds left and formats codes', async () => {
    const t = await generateTotp({ secret: SHA1, algorithm: 'SHA1', digits: 6, period: 30 }, 61_000);
    expect(t.secondsRemaining).toBe(29);
    expect(formatTotpCode('123456')).toBe('123 456');
    expect(formatTotpCode('12345678')).toBe('1234 5678');
  });
});
