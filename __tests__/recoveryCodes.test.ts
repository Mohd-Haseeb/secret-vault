import { entryExpiryMs, formatIsoDay, parseIsoDay } from '../src/vault/expiry';
import {
  editRecoveryCodes,
  mergeRecoveryCodes,
  parsePastedCodes,
  parseRecoveryCodes,
  serializeRecoveryCodes,
} from '../src/vault/recoveryCodes';

describe('recovery codes', () => {
  it('splits a paste on lines, dropping numbering, bullets, blanks and repeats', () => {
    expect(parsePastedCodes('1. abcd-efgh\n2) 1234 5678\n\n- zz99\n• yy88\n* zz99\n').map((item) => item.code)).toEqual([
      'abcd-efgh',
      '1234 5678',
      'zz99',
      'yy88',
    ]);
  });

  it('splits a single line on commas and semicolons, keeping inner spaces and dashes', () => {
    expect(parsePastedCodes('aaaa-bbbb, cccc dddd; 123456').map((item) => item.code)).toEqual([
      'aaaa-bbbb',
      'cccc dddd',
      '123456',
    ]);
  });

  it('keeps digit-only codes that merely contain punctuation', () => {
    expect(parsePastedCodes('12345678\n1234.5678').map((item) => item.code)).toEqual(['12345678', '1234.5678']);
  });

  it('round-trips used marks and keeps them across an edit of the text', () => {
    const stored = serializeRecoveryCodes([
      { code: 'one', used: true },
      { code: 'two', used: false },
    ]);
    expect(stored).toBe('[x] one\ntwo');
    expect(parseRecoveryCodes(stored)).toEqual([
      { code: 'one', used: true },
      { code: 'two', used: false },
    ]);
    expect(editRecoveryCodes('three\none', new Set(['one']))).toBe('three\n[x] one');
  });

  it('merges lists, used winning', () => {
    expect(mergeRecoveryCodes(['a\n[x] b', '[x] a\nc'])).toBe('[x] a\n[x] b\nc');
  });
});

describe('expiry dates', () => {
  it('reads real calendar days only', () => {
    expect(parseIsoDay('2031-12-03')).not.toBeNull();
    expect(parseIsoDay('2031-02-30')).toBeNull();
    expect(parseIsoDay('next year')).toBeNull();
    expect(formatIsoDay('2031-12-03')).toBe('3 Dec 2031');
    expect(formatIsoDay('spring 2031')).toBe('spring 2031');
  });

  it('expires cards at the end of the month and IDs at the end of the day', () => {
    const card = { kind: 'card' as const, fields: [{ key: 'expiry', label: 'Expiry', value: '02/28' }] };
    expect(entryExpiryMs(card)).toBe(new Date(2028, 1, 29, 23, 59, 59, 999).getTime());
    const id = {
      kind: 'identity' as const,
      fields: [{ key: 'expiry', label: 'Expiry date', value: '2028-02-10' }],
    };
    expect(entryExpiryMs(id)).toBe(new Date(2028, 1, 10, 23, 59, 59, 999).getTime());
    expect(entryExpiryMs({ kind: 'login', fields: id.fields })).toBeNull();
  });
});
