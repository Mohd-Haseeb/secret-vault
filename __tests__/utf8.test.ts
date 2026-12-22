import { utf8Decode, utf8DecodeFallback } from '../src/utils/utf8';

const enc = (s: string) => new TextEncoder().encode(s);

describe('utf8DecodeFallback', () => {
  it('matches TextDecoder on ASCII, accents, CJK, emoji and JSON', () => {
    const samples = [
      '',
      'plain ascii',
      'Café crème – “quotes” ✓',
      '密码 パスワード 비밀번호',
      '🔐 vault 👍🏽 family: 👨‍👩‍👧',
      JSON.stringify({ secret: 'p@ss🔑', notes: 'line1\nline2\t\u0000' }),
    ];
    for (const s of samples) {
      expect(utf8DecodeFallback(enc(s))).toBe(s);
      expect(utf8Decode(enc(s))).toBe(s);
    }
  });

  it('decodes long input (chunked String.fromCharCode)', () => {
    const s = 'ab€🔐'.repeat(20000);
    expect(utf8DecodeFallback(enc(s))).toBe(s);
  });

  it('replaces invalid sequences like TextDecoder does', () => {
    const bad = [
      new Uint8Array([0xff]),
      new Uint8Array([0xc0, 0xaf]), // overlong
      new Uint8Array([0xed, 0xa0, 0x80]), // surrogate
      new Uint8Array([0xe2, 0x82]), // truncated
      new Uint8Array([0x61, 0x80, 0x62]),
    ];
    for (const b of bad) {
      expect(utf8DecodeFallback(b)).toBe(new TextDecoder().decode(b));
    }
  });
});
