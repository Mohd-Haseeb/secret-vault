import {
  formatTotpCode,
  generateTotp,
  parseTotp,
  serializeTotp,
} from '../src/vault/totp';
import { TotpAlgorithm } from '../src/types';

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(text: string) {
  let bits = '';
  for (const ch of Buffer.from(text, 'ascii')) bits += ch.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)];
  return out;
}

const SECRETS: Record<TotpAlgorithm, string> = {
  SHA1: base32('12345678901234567890'),
  SHA256: base32('12345678901234567890123456789012'),
  SHA512: base32('1234567890123456789012345678901234567890123456789012345678901234'),
};

const VECTORS: [number, Record<TotpAlgorithm, string>][] = [
  [59, { SHA1: '94287082', SHA256: '46119246', SHA512: '90693936' }],
  [1111111109, { SHA1: '07081804', SHA256: '68084774', SHA512: '25091201' }],
  [1111111111, { SHA1: '14050471', SHA256: '67062674', SHA512: '99943326' }],
  [1234567890, { SHA1: '89005924', SHA256: '91819424', SHA512: '93441116' }],
  [2000000000, { SHA1: '69279037', SHA256: '90698825', SHA512: '38618901' }],
  [20000000000, { SHA1: '65353130', SHA256: '77737706', SHA512: '47863826' }],
];

describe('generateTotp (RFC 6238 vectors)', () => {
  for (const [seconds, expected] of VECTORS) {
    for (const algorithm of ['SHA1', 'SHA256', 'SHA512'] as const) {
      it(`${algorithm} at t=${seconds}`, () => {
        const result = generateTotp(
          { secret: SECRETS[algorithm], algorithm, digits: 8, period: 30 },
          seconds * 1000,
        );
        expect(result.code).toBe(expected[algorithm]);
        expect(result.period).toBe(30);
      });
    }
  }

  it('reports seconds remaining and 6-digit codes', () => {
    const r = generateTotp(
      { secret: SECRETS.SHA1, algorithm: 'SHA1', digits: 6, period: 30 },
      59_000,
    );
    expect(r.code).toBe('287082');
    expect(r.secondsRemaining).toBe(1);
    expect(
      generateTotp({ secret: SECRETS.SHA1, algorithm: 'SHA1', digits: 6, period: 30 }, 60_000)
        .secondsRemaining,
    ).toBe(30);
  });
});

describe('parseTotp / serializeTotp', () => {
  it('parses a bare, messy base32 secret', () => {
    expect(parseTotp('jbsw y3dp ehpk 3pxp==')).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
    });
  });

  it('parses otpauth URIs with label issuer and params', () => {
    const params = parseTotp(
      'otpauth://totp/GitHub:me%40x.com?secret=JBSWY3DPEHPK3PXP&algorithm=SHA256&digits=8&period=60',
    );
    expect(params).toEqual({
      secret: 'JBSWY3DPEHPK3PXP',
      algorithm: 'SHA256',
      digits: 8,
      period: 60,
      issuer: 'GitHub',
      account: 'me@x.com',
    });
  });

  it('prefers the issuer query parameter', () => {
    expect(
      parseTotp('otpauth://totp/Old:a?secret=JBSWY3DPEHPK3PXP&issuer=New')?.issuer,
    ).toBe('New');
  });

  it('rejects invalid input', () => {
    expect(parseTotp('')).toBeNull();
    expect(parseTotp('otpauth://hotp/x?secret=JBSWY3DPEHPK3PXP&counter=1')).toBeNull();
    expect(parseTotp('not base32 !!!')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&digits=5')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=0')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&period=-5')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP&algorithm=MD5')).toBeNull();
    expect(parseTotp('otpauth://totp/x?secret=1189')).toBeNull();
  });

  it('round-trips through serialize', () => {
    const params = parseTotp(
      'otpauth://totp/Acme%20Co:jo%40x.com?secret=JBSWY3DPEHPK3PXP&digits=7&period=45',
    )!;
    const uri = serializeTotp(params);
    expect(uri).toBe(
      'otpauth://totp/Acme%20Co:jo%40x.com?secret=JBSWY3DPEHPK3PXP&issuer=Acme%20Co&algorithm=SHA1&digits=7&period=45',
    );
    expect(parseTotp(uri)).toEqual(params);
  });
});

describe('formatTotpCode', () => {
  it('groups digits', () => {
    expect(formatTotpCode('123456')).toBe('123 456');
    expect(formatTotpCode('12345678')).toBe('1234 5678');
  });
});
