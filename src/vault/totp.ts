import { hmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { TotpAlgorithm, TotpParams } from '../types';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): Uint8Array | null {
  if (!/^[A-Z2-7]+$/.test(input)) return null;
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of input) {
    value = (value << 5) | BASE32_ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
      value &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(out);
}

function cleanSecret(raw: string): string {
  return raw.replace(/[\s-]+/g, '').replace(/=+$/, '').toUpperCase();
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '));
  } catch {
    return value;
  }
}

const MIN_SECRET_LENGTH = 8;

/**
 * Parses an otpauth://totp URI or a bare base32 secret. Returns null for
 * anything invalid (including hotp).
 */
export function parseTotp(input: string): TotpParams | null {
  const text = (input ?? '').trim();
  if (!text) return null;

  if (!/^otpauth:\/\//i.test(text)) {
    const secret = cleanSecret(text);
    if (secret.length < MIN_SECRET_LENGTH || !base32Decode(secret)) return null;
    return { secret, algorithm: 'SHA1', digits: 6, period: 30 };
  }

  const match = /^otpauth:\/\/([^/?#]+)\/?([^?#]*)(?:\?([^#]*))?/i.exec(text);
  if (!match || match[1].toLowerCase() !== 'totp') return null;

  const label = safeDecode(match[2]);
  const query: Record<string, string> = {};
  for (const pair of (match[3] ?? '').split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = safeDecode(eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
    query[key] = safeDecode(eq >= 0 ? pair.slice(eq + 1) : '');
  }

  const secret = cleanSecret(query.secret ?? '');
  if (secret.length < MIN_SECRET_LENGTH || !base32Decode(secret)) return null;

  const algorithmRaw = (query.algorithm ?? 'SHA1').toUpperCase().replace('-', '');
  if (algorithmRaw !== 'SHA1' && algorithmRaw !== 'SHA256' && algorithmRaw !== 'SHA512') {
    return null;
  }

  const digits = query.digits === undefined ? 6 : Number(query.digits);
  if (digits !== 6 && digits !== 7 && digits !== 8) return null;

  const period = query.period === undefined ? 30 : Number(query.period);
  if (!Number.isFinite(period) || !Number.isInteger(period) || period <= 0) return null;

  let issuer: string | undefined;
  let account: string | undefined;
  const colon = label.indexOf(':');
  if (colon >= 0) {
    issuer = label.slice(0, colon).trim() || undefined;
    account = label.slice(colon + 1).trim() || undefined;
  } else {
    account = label.trim() || undefined;
  }
  if (query.issuer?.trim()) issuer = query.issuer.trim();

  const params: TotpParams = {
    secret,
    algorithm: algorithmRaw as TotpAlgorithm,
    digits,
    period,
  };
  if (issuer) params.issuer = issuer;
  if (account) params.account = account;
  return params;
}

/** Normalized otpauth:// URI for storage. */
export function serializeTotp(params: TotpParams): string {
  const issuer = params.issuer?.trim();
  const account = params.account?.trim();
  const labelParts = [issuer, account].filter(Boolean).map((part) => encodeURIComponent(part as string));
  const label = issuer && account ? `${labelParts[0]}:${labelParts[1]}` : labelParts.join('');
  const query = [
    `secret=${params.secret}`,
    issuer ? `issuer=${encodeURIComponent(issuer)}` : null,
    `algorithm=${params.algorithm}`,
    `digits=${params.digits}`,
    `period=${params.period}`,
  ].filter(Boolean);
  return `otpauth://totp/${label}?${query.join('&')}`;
}

function hashFor(algorithm: TotpAlgorithm) {
  if (algorithm === 'SHA256') return sha256;
  if (algorithm === 'SHA512') return sha512;
  return sha1;
}

/** RFC 6238 TOTP (RFC 4226 truncation). Synchronous. */
export function generateTotp(
  params: TotpParams,
  nowMs: number = Date.now(),
): { code: string; secondsRemaining: number; period: number } {
  const key = base32Decode(cleanSecret(params.secret)) ?? new Uint8Array();
  const seconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(seconds / params.period);

  const message = new Uint8Array(8);
  let remaining = counter;
  for (let i = 7; i >= 0; i -= 1) {
    message[i] = remaining % 256;
    remaining = Math.floor(remaining / 256);
  }

  const digest = hmac(hashFor(params.algorithm), key, message);
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) * 2 ** 24) +
    (digest[offset + 1] << 16) +
    (digest[offset + 2] << 8) +
    digest[offset + 3];
  const code = String(binary % 10 ** params.digits).padStart(params.digits, '0');

  return {
    code,
    secondsRemaining: params.period - (seconds % params.period),
    period: params.period,
  };
}

/** "123456" -> "123 456", "12345678" -> "1234 5678". */
export function formatTotpCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  if (code.length === 7) return `${code.slice(0, 3)} ${code.slice(3)}`;
  return code;
}
