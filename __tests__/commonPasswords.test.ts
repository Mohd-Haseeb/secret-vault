import { isCommonPassword } from '../src/vault/commonPasswords';
import { computePasswordHealth } from '../src/vault/health';
import { estimatePasswordStrength } from '../src/vault/vaultHelpers';
import { SecretSummary } from '../src/types';
import * as nodeCrypto from 'crypto';
import { COMMON_PASSWORDS_GCS as GCS } from '../src/vault/data/commonPasswords';

describe('common password block index', () => {
  it('checkpoints match a full reference decode of the bit stream', () => {
    const bytes = Buffer.from(GCS.base64, 'base64');
    const unit = 2 ** GCS.p;
    let bit = 0;
    let prev = 0;
    const values: number[] = [];
    for (let i = 0; i < GCS.count; i += 1) {
      if (i % GCS.block === 0) {
        const b = i / GCS.block;
        expect(GCS.blockBits[b]).toBe(bit);
        expect(GCS.blockBases[b]).toBe(prev);
      }
      let q = 0;
      while ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1) {
        q += 1;
        bit += 1;
      }
      bit += 1;
      let r = 0;
      for (let k = 0; k < GCS.p; k += 1) {
        r = r * 2 + ((bytes[bit >> 3] >> (7 - (bit & 7))) & 1);
        bit += 1;
      }
      prev += q * unit + r;
      values.push(prev);
    }
    expect(GCS.blockBases).toHaveLength(Math.ceil(GCS.count / GCS.block));
    expect(values).toHaveLength(GCS.count);
  });

  it('finds words across the list and stays quiet for random strings', () => {
    for (const pw of ['123456', 'password', 'dragon', 'monkey', 'sunshine', 'princess', 'football', 'shadow', 'master', 'trustno1', 'zxcvbnm', 'abc123']) {
      expect(isCommonPassword(pw)).toBe(true);
      expect(isCommonPassword(pw.toUpperCase())).toBe(true);
    }
    expect(isCommonPassword('password')).toBe(true); // repeated query, cached
    expect(isCommonPassword('qZ9!vK2#rT8$wL5')).toBe(false);
  });
});

describe('isCommonPassword', () => {
  it('flags well-known passwords, case-insensitively', () => {
    for (const pw of ['123456', 'password', 'qwerty', 'letmein', 'Password', 'PASSWORD', 'iloveyou']) {
      expect(isCommonPassword(pw)).toBe(true);
    }
  });

  it('does not flag empty, long or random strong passwords', () => {
    expect(isCommonPassword('')).toBe(false);
    expect(isCommonPassword('x'.repeat(100))).toBe(false);
    let flagged = 0;
    for (let i = 0; i < 20000; i += 1) {
      if (isCommonPassword(nodeCrypto.randomBytes(12).toString('base64'))) flagged += 1;
    }
    expect(flagged).toBe(0);
  });

  it('scores a common password 0 with a hint', () => {
    const result = estimatePasswordStrength('password123');
    expect(result.score).toBe(0);
    expect(result.hint).toBeTruthy();
    expect(estimatePasswordStrength('kT9#vQ2$mZ7!pL4@xW8').hint).toBeUndefined();
  });
});

describe('password health: common', () => {
  const entry = (id: string): SecretSummary =>
    ({ id, label: id, kind: 'login', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }) as SecretSummary;

  it('lists common passwords once, outside "weak"', () => {
    const values = new Map([
      ['a', 'password1'],
      ['b', 'kT9#vQ2$mZ7!pL4@xW8'],
    ]);
    const report = computePasswordHealth([entry('a'), entry('b')], values, Date.parse('2026-02-01'));
    expect(report.common).toEqual(['a']);
    expect(report.weak).toEqual([]);
    expect(report.score).toBe(50);
  });
});
