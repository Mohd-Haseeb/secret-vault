/**
 * Google Authenticator's "Export accounts" QR codes:
 * `otpauth-migration://offline?data=<base64 protobuf>`. Pure; nothing is logged or stored.
 *
 *   MigrationPayload { repeated OtpParameters otp_parameters = 1; int32 version = 2;
 *                      int32 batch_size = 3; int32 batch_index = 4; int32 batch_id = 5 }
 *   OtpParameters    { bytes secret = 1; string name = 2; string issuer = 3; Algorithm algorithm = 4;
 *                      DigitCount digits = 5; OtpType type = 6; int64 counter = 7 }
 *
 * The decoder is hand-written and strict: every read is bounds-checked, unknown fields are
 * skipped, and anything malformed makes the whole code invalid (null), never a partial list.
 */
import type { TotpAlgorithm, TotpParams } from '../types';
import { utf8Decode } from '../utils/utf8';
import { parseTotp } from './totp';

export type SkippedReason = 'hotp' | 'md5' | 'short' | 'unsupported';

/** An account in the export that Secret Vault can't make codes for. No secret. */
export type SkippedAccount = { name: string; reason: SkippedReason };

export type MigrationPayload = {
  accounts: TotpParams[];
  skipped: SkippedAccount[];
  /** Large exports span several QR codes: `batchIndex` of `batchSize`, all with one `batchId`. */
  batchSize: number;
  batchIndex: number;
  batchId: number;
};

/** A QR code holds about 3 KB; anything far beyond that was not made by an authenticator. */
const MAX_TEXT_LENGTH = 200_000;
const MAX_BATCH_SIZE = 100;
/** Real keys are 10 to 64 bytes; secure storage can't take arbitrarily large values. */
const MAX_SECRET_BYTES = 512;
const MAX_NAME_LENGTH = 128;

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function isMigrationUri(text: string): boolean {
  return /^\s*otpauth-migration:\/\//i.test(text);
}

function decodeBase64(text: string): Uint8Array | null {
  const body = text.replace(/={1,2}$/, '');
  if (!body || body.length % 4 === 1 || !/^[A-Za-z0-9+/]+$/.test(body)) return null;
  const out = new Uint8Array(Math.floor((body.length * 3) / 4));
  let value = 0;
  let bits = 0;
  let at = 0;
  for (let i = 0; i < body.length; i += 1) {
    value = ((value << 6) | BASE64.indexOf(body[i])) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[at] = (value >>> bits) & 0xff;
      at += 1;
    }
  }
  return out;
}

function encodeBase32(bytes: Uint8Array): string {
  let out = '';
  let value = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    value = ((value << 8) | bytes[i]) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32[(value >>> bits) & 31];
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

type Varint = { low: number; high: boolean; next: number };

/** `low` is the lowest 32 bits; `high` says something was set above them. */
function readVarint(buf: Uint8Array, start: number): Varint | null {
  let low = 0;
  let high = false;
  let pos = start;
  for (let i = 0; i < 10; i += 1) {
    if (pos >= buf.length) return null;
    const byte = buf[pos];
    pos += 1;
    const chunk = byte & 0x7f;
    if (i < 4) low |= chunk << (7 * i);
    else if (i === 4) {
      low |= (chunk & 0x0f) << 28;
      if (chunk & 0x70) high = true;
    } else if (chunk) high = true;
    if (!(byte & 0x80)) return { low: low >>> 0, high, next: pos };
  }
  return null;
}

type Field =
  | { field: number; wire: 0; value: number; high: boolean }
  | { field: number; wire: 2; bytes: Uint8Array }
  | { field: number; wire: 1 | 5 };

/** Every field of one message, or null if it is cut short or uses a wire type protobuf 3 doesn't. */
function readFields(buf: Uint8Array): Field[] | null {
  const fields: Field[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag || tag.high) return null;
    pos = tag.next;
    const field = tag.low >>> 3;
    const wire = tag.low & 7;
    if (field === 0) return null;
    if (wire === 0) {
      const value = readVarint(buf, pos);
      if (!value) return null;
      fields.push({ field, wire, value: value.low, high: value.high });
      pos = value.next;
    } else if (wire === 2) {
      const length = readVarint(buf, pos);
      if (!length || length.high || length.low > buf.length - length.next) return null;
      pos = length.next + length.low;
      fields.push({ field, wire, bytes: buf.subarray(length.next, pos) });
    } else if (wire === 1 || wire === 5) {
      pos += wire === 1 ? 8 : 4;
      if (pos > buf.length) return null;
      fields.push({ field, wire });
    } else {
      return null;
    }
  }
  return fields;
}

/** Names come from a QR code: no control or text-direction characters, and a sane length. */
function cleanName(bytes: Uint8Array): string {
  const text = utf8Decode(bytes)
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .trim();
  // By code point, so a surrogate pair is never cut in half.
  return Array.from(text).slice(0, MAX_NAME_LENGTH).join('').trim();
}

/** Google stores "Issuer:account" in the name, often repeating the issuer field. */
function splitName(name: string, issuer: string): { issuer: string; account: string } {
  const colon = name.indexOf(':');
  if (colon < 0) return { issuer, account: name };
  const prefix = name.slice(0, colon).trim();
  const rest = name.slice(colon + 1).trim();
  if (!issuer) return { issuer: prefix, account: rest };
  return prefix.toLowerCase() === issuer.toLowerCase() ? { issuer, account: rest } : { issuer, account: name };
}

type Parsed = { account: TotpParams } | { skipped: SkippedAccount };

function parseAccount(bytes: Uint8Array): Parsed | null {
  const fields = readFields(bytes);
  if (!fields) return null;
  let secret: Uint8Array = new Uint8Array(0);
  let name = '';
  let issuerField = '';
  let algorithm = 0;
  let digits = 0;
  let type = 0;
  for (const item of fields) {
    if (item.field > 7) continue;
    if (item.field <= 3) {
      if (item.wire !== 2) return null;
      if (item.field === 1) secret = item.bytes;
      else if (item.field === 2) name = cleanName(item.bytes);
      else issuerField = cleanName(item.bytes);
    } else {
      if (item.wire !== 0) return null;
      // Out-of-range enums (above 32 bits) stay out of range.
      const value = item.high ? Number.MAX_SAFE_INTEGER : item.value;
      if (item.field === 4) algorithm = value;
      else if (item.field === 5) digits = value;
      else if (item.field === 6) type = value;
    }
  }

  const { issuer, account } = splitName(name, issuerField);
  const skip = (reason: SkippedReason): Parsed => ({
    skipped: { name: [issuer, account].filter(Boolean).join(': ') || 'Unnamed account', reason },
  });
  if (type === 1) return skip('hotp');
  if (algorithm === 4) return skip('md5');
  if (type > 2 || algorithm > 4 || digits > 2) return skip('unsupported');
  if (secret.length === 0 || secret.length > MAX_SECRET_BYTES) return skip('unsupported');
  const encoded = encodeBase32(secret);
  // The same minimum length the rest of the app applies to a setup key.
  if (!parseTotp(encoded)) return skip('short');

  const params: TotpParams = {
    secret: encoded,
    algorithm: (['SHA1', 'SHA1', 'SHA256', 'SHA512'] as TotpAlgorithm[])[algorithm],
    digits: digits === 2 ? 8 : 6,
    period: 30,
  };
  if (issuer) params.issuer = issuer;
  if (account) params.account = account;
  return { account: params };
}

function decodePayload(bytes: Uint8Array): MigrationPayload | null {
  const fields = readFields(bytes);
  if (!fields) return null;
  const accounts: TotpParams[] = [];
  const skipped: SkippedAccount[] = [];
  let batchSize = 0;
  let batchIndex = 0;
  let batchId = 0;
  for (const item of fields) {
    if (item.field === 1) {
      if (item.wire !== 2) return null;
      const parsed = parseAccount(item.bytes);
      if (!parsed) return null;
      if ('account' in parsed) accounts.push(parsed.account);
      else skipped.push(parsed.skipped);
    } else if (item.field >= 2 && item.field <= 5) {
      if (item.wire !== 0) return null;
      // batch_id is a random int32 and may be negative; size and index may not.
      if (item.field === 5) batchId = item.value | 0;
      else if (item.field !== 2) {
        if (item.high) return null;
        if (item.field === 3) batchSize = item.value;
        else batchIndex = item.value;
      }
    }
  }
  if (accounts.length === 0 && skipped.length === 0) return null;
  batchSize = batchSize || 1;
  if (batchSize > MAX_BATCH_SIZE || batchIndex >= batchSize) return null;
  return { accounts, skipped, batchSize, batchIndex, batchId };
}

/** Parses one export QR code. Null for anything that isn't a complete, well-formed one. */
export function parseMigrationUri(input: string): MigrationPayload | null {
  if (typeof input !== 'string' || input.length > MAX_TEXT_LENGTH) return null;
  const match = /^\s*otpauth-migration:\/\/offline\/?\?([^#]*)/i.exec(input);
  if (!match) return null;
  const pair = match[1].split('&').find((part) => /^data=/i.test(part));
  if (!pair) return null;
  let data: string;
  try {
    data = decodeURIComponent(pair.slice(5)).replace(/[\r\n\t]/g, '');
  } catch {
    return null;
  }
  // Some QR readers turn "+" into a space. Trailing spaces may also just be padding from a paste.
  const bytes = decodeBase64(data.replace(/ /g, '+')) ?? decodeBase64(data.trim().replace(/ /g, '+'));
  return bytes ? decodePayload(bytes) : null;
}
