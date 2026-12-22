import * as Crypto from 'expo-crypto';
import {
  EntryField,
  EntryKind,
  PasswordHistoryItem,
  PasswordOptions,
  PasswordStrength,
  SecretDraft,
  SecretSummary,
  VaultSettings,
} from '../types';
import { ENTRY_TEMPLATES, resolveEntryKind } from './templates';
import { sanitizeAppCerts } from './appCerts';
import { isCommonPassword } from './commonPasswords';
import type * as TotpModule from './totp';

let totpModule: typeof TotpModule | null = null;
/**
 * The TOTP code (and @noble/hashes, whose sha512 builds its tables on load)
 * loads on first use instead of on the startup path.
 */
function loadTotp(): typeof TotpModule {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  totpModule ??= require('./totp') as typeof TotpModule;
  return totpModule;
}

export const parseTotp: typeof TotpModule.parseTotp = (input) => loadTotp().parseTotp(input);
export const serializeTotp: typeof TotpModule.serializeTotp = (params) =>
  loadTotp().serializeTotp(params);
export const generateTotp: typeof TotpModule.generateTotp = (params, nowMs) =>
  loadTotp().generateTotp(params, nowMs);
export const formatTotpCode: typeof TotpModule.formatTotpCode = (code) =>
  loadTotp().formatTotpCode(code);

export type PersistedSecretEntry = SecretSummary & {
  secret: string;
  /** Secret template field values; undefined = leave stored value untouched. */
  secretFields?: EntryField[];
  /** Normalized otpauth URI, null = delete, undefined = leave untouched. */
  totp?: string | null;
  /** Newest first; undefined = leave stored history untouched. */
  history?: PasswordHistoryItem[];
};

export const MAX_HISTORY = 10;

/** Draft with template fields seeded (empty values; wifi security defaults to WPA). */
export function createEmptyDraft(kind: EntryKind): SecretDraft {
  const template = ENTRY_TEMPLATES[kind];
  return {
    id: undefined,
    createdAt: undefined,
    label: '',
    secret: '',
    notes: '',
    tags: '',
    collection: '',
    username: '',
    websites: '',
    kind,
    fields: template.fields.map((spec) => ({
      key: spec.key,
      label: spec.label,
      // The option pickers show a choice from the start, so the draft holds it.
      value:
        kind === 'wifi' && spec.key === 'security'
          ? 'WPA'
          : kind === 'identity' && spec.key === 'docType'
            ? 'passport'
            : '',
    })),
    secretFields: template.secretFields.map((spec) => ({
      key: spec.key,
      label: spec.label,
      value: '',
    })),
    totp: '',
  };
}

function cleanFields(fields: EntryField[] | undefined): EntryField[] {
  return (fields ?? [])
    .map((field) => ({
      ...field,
      key: field.key.trim() || 'custom',
      label: field.label.trim() || 'Field',
      value: field.value.trim(),
    }))
    .filter((field) => field.value.length > 0);
}

export function normalizeTags(rawTags: string): string[] {
  return Array.from(
    new Set(
      rawTags
        .split(',')
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  ).sort((left, right) => left.localeCompare(right));
}

export function normalizeLabelForComparison(label: string) {
  return label.trim().toLocaleLowerCase();
}

function normalizeOptionalText(value: string) {
  const normalized = value.trim().replace(/\s+/g, ' ');
  return normalized.length > 0 ? normalized : undefined;
}

export function createSecretEntry(
  draft: SecretDraft,
  pinned = false,
): PersistedSecretEntry {
  const now = new Date().toISOString();
  const websites = normalizeWebsites(draft.websites ?? '');
  const kind = draft.kind ?? resolveEntryKind({
    username: draft.username,
    websites,
  });
  const fields = cleanFields(draft.fields);
  const secretFields = cleanFields(draft.secretFields);
  const totpParams = draft.totp?.trim() ? parseTotp(draft.totp) : null;
  const codeOnly = kind === 'login' && !!totpParams && !draft.secret.trim();

  return {
    id: draft.id ?? `secret_${Crypto.randomUUID()}`,
    label: draft.label.trim(),
    // Stored exactly as entered: a password may legitimately start or end with
    // a space, and a captured login must fill back byte-for-byte.
    secret: codeOnly ? '' : draft.secret,
    notes: normalizeOptionalText(draft.notes),
    tags: normalizeTags(draft.tags),
    collection: normalizeOptionalText(draft.collection),
    pinned,
    createdAt: draft.createdAt ?? now,
    updatedAt: now,
    username: normalizeOptionalText(draft.username ?? ''),
    websites: websites.length > 0 ? websites : undefined,
    appCerts: sanitizeAppCerts(draft.appCerts, websites),
    kind,
    fields: fields.length > 0 ? fields : undefined,
    secretFieldKeys: secretFields.length > 0 ? secretFields.map((f) => f.key) : undefined,
    hasTotp: totpParams ? true : undefined,
    codeOnly: codeOnly ? true : undefined,
    passwordChangedAt: draft.createdAt ? undefined : now,
    secretFields,
    totp: totpParams ? serializeTotp(totpParams) : null,
  };
}

/**
 * A login may be saved without a password when it has a valid 2FA key (a
 * "code-only" login: the password is kept somewhere else).
 */
export function isCodeOnlyDraft(draft: Pick<SecretDraft, 'kind' | 'secret' | 'totp'>): boolean {
  return (
    draft.kind === 'login' &&
    !draft.secret.trim() &&
    !!draft.totp?.trim() &&
    parseTotp(draft.totp) !== null
  );
}

/** A Wi-Fi entry with security "None": it legitimately has no primary value. */
export function isOpenWifi(entry: {
  kind?: string;
  fields?: { key: string; value: string }[];
}): boolean {
  return (
    entry.kind === 'wifi' &&
    (entry.fields ?? []).find((field) => field.key === 'security')?.value === 'nopass'
  );
}

/** Network name and security of a Wi-Fi entry; null when it isn't one or has no name. */
export function wifiDetails(entry: {
  kind?: string;
  fields?: { key: string; value: string }[];
}): { ssid: string; security: 'WPA' | 'WEP' | 'nopass' } | null {
  if (entry.kind !== 'wifi') return null;
  const fields = entry.fields ?? [];
  const ssid = fields.find((field) => field.key === 'ssid')?.value ?? '';
  if (!ssid) return null;
  const raw = fields.find((field) => field.key === 'security')?.value;
  const security = raw === 'WEP' || raw === 'nopass' ? raw : 'WPA';
  return { ssid, security };
}

const HOST_PATTERN = /^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/;

/**
 * Turns free text (URLs, domains, Android package names) into a deduplicated
 * list of bare hostnames / package names. Parsing is string-based on purpose:
 * React Native's URL polyfill does not implement `hostname`.
 */
export function normalizeWebsites(raw: string): string[] {
  const result: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    let item = token.trim().toLowerCase();
    if (!item) continue;
    item = item.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    item = item.split(/[/?#]/)[0];
    const at = item.lastIndexOf('@');
    if (at >= 0) item = item.slice(at + 1);
    item = item.replace(/:\d*$/, '');
    item = item.replace(/\.+$/, '');
    item = item.replace(/^www\./, '');
    if (!HOST_PATTERN.test(item)) continue;
    if (!result.includes(item)) result.push(item);
  }
  return result;
}

export function isLoginEntry(
  entry: Pick<SecretSummary, 'kind' | 'username' | 'websites'>,
): boolean {
  return (
    resolveEntryKind(entry) === 'login' &&
    ((entry.username?.trim().length ?? 0) > 0 ||
      (entry.websites?.length ?? 0) > 0)
  );
}

export const defaultPasswordOptions: PasswordOptions = {
  length: 20,
  uppercase: true,
  lowercase: true,
  numbers: true,
  symbols: true,
};

const CHAR_CLASSES = {
  uppercase: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  lowercase: 'abcdefghijklmnopqrstuvwxyz',
  numbers: '0123456789',
  symbols: '!@#$%^&*()-_=+[]{};:,.?/~',
} as const;

/** Uniform integer in [0, max) using rejection sampling (no modulo bias). */
function secureRandomInt(max: number): number {
  const limit = Math.floor(256 / max) * max;
  for (;;) {
    const bytes = Crypto.getRandomBytes(32);
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] < limit) return bytes[i] % max;
    }
  }
}

export function generatePassword(options: PasswordOptions): string {
  const length = Math.min(
    128,
    Math.max(8, Math.floor(Number.isFinite(options.length) ? options.length : 20)),
  );
  let classes: string[] = (
    ['uppercase', 'lowercase', 'numbers', 'symbols'] as const
  )
    .filter((key) => options[key])
    .map((key) => CHAR_CLASSES[key]);
  if (classes.length === 0) {
    classes = [CHAR_CLASSES.lowercase, CHAR_CLASSES.numbers];
  }

  const pool = classes.join('');
  const chars: string[] = classes.map(
    (set) => set[secureRandomInt(set.length)],
  );
  while (chars.length < length) {
    chars.push(pool[secureRandomInt(pool.length)]);
  }
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = secureRandomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

const STRENGTH_LABELS = [
  'Very weak',
  'Weak',
  'Fair',
  'Strong',
  'Very strong',
] as const;

export function estimatePasswordStrength(password: string): PasswordStrength & { hint?: string } {
  if (!password) return { score: 0, label: STRENGTH_LABELS[0] };
  if (isCommonPassword(password)) {
    return { score: 0, label: STRENGTH_LABELS[0], hint: 'Found in lists of leaked passwords' };
  }

  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(password)) pool += 32;

  const unique = new Set(password).size;
  // Repeated characters contribute far less than fresh ones.
  const effectiveLength = unique + (password.length - unique) * 0.25;
  const bits = effectiveLength * Math.log2(Math.max(pool, 2));

  let score: 0 | 1 | 2 | 3 | 4;
  if (bits < 28) score = 0;
  else if (bits < 40) score = 1;
  else if (bits < 60) score = 2;
  else if (bits < 80) score = 3;
  else score = 4;
  if (password.length < 8 && score > 1) score = 1;

  return { score, label: STRENGTH_LABELS[score] };
}

export function getClipboardTimeoutMs(
  timeout: VaultSettings['clipboardTimeout'],
) {
  switch (timeout) {
    case '15s':
      return 15_000;
    case '90s':
      return 90_000;
    case '45s':
    default:
      return 45_000;
  }
}

export function getClipboardTimeoutLabel(
  timeout: VaultSettings['clipboardTimeout'],
) {
  switch (timeout) {
    case '15s':
      return '15 seconds';
    case '90s':
      return '90 seconds';
    case '45s':
    default:
      return '45 seconds';
  }
}

/** Metadata field keys that are internal identifiers or settings, not something a user searches for. */
const UNSEARCHABLE_FIELD_KEYS = new Set([
  'security',
  'expiry',
  'issued',
  'passkeyId',
  'userHandle',
  'credentialId',
  'appCertSha256',
]);

/**
 * Lower-cased text the vault search matches against: label, username, notes,
 * folder, tags, websites, plus non-secret template fields such as the Wi-Fi
 * network name, card holder, API key ID and a passkey's site / user / origin.
 * Metadata only: never includes a secret value. Entries are immutable, so
 * callers can cache the result per entry object.
 */
export function entrySearchText(entry: SecretSummary): string {
  const parts = [
    entry.label,
    entry.username ?? '',
    entry.notes ?? '',
    entry.collection ?? '',
    entry.tags.join(' '),
    (entry.websites ?? []).join(' '),
  ];
  for (const field of entry.fields ?? []) {
    if (field.value && !UNSEARCHABLE_FIELD_KEYS.has(field.key)) parts.push(field.value);
  }
  return parts.join('\n').toLowerCase();
}

export function toSecretSummary(entry: PersistedSecretEntry): SecretSummary {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { secret, secretFields, totp, history, ...summary } = entry;
  return summary;
}

/**
 * `summary` with the files `list` shows for that entry now. A save works from an earlier snapshot,
 * and storage keeps its own list (saveSecretEntries), so a file added meanwhile must stay visible.
 */
export function withListedAttachments(
  summary: SecretSummary,
  list: readonly SecretSummary[],
): SecretSummary {
  const listed = list.find((item) => item.id === summary.id);
  return listed && listed.attachments !== summary.attachments
    ? { ...summary, attachments: listed.attachments }
    : summary;
}

/** Escapes a value for the WIFI: QR payload. */
function escapeWifi(value: string): string {
  return value.replace(/([\\;,:"])/g, '\\$1');
}

export function buildWifiQrPayload({
  ssid,
  security,
  password,
  hidden,
}: {
  ssid: string;
  security: string;
  password: string;
  hidden?: boolean;
}): string {
  const type = security === 'WEP' ? 'WEP' : security === 'nopass' ? 'nopass' : 'WPA';
  let payload = `WIFI:T:${type};S:${escapeWifi(ssid)};`;
  if (type !== 'nopass') payload += `P:${escapeWifi(password)};`;
  if (hidden) payload += 'H:true;';
  return `${payload};`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatRelativeTime(
  iso: string | undefined,
  nowMs: number = Date.now(),
): string {
  if (!iso) return 'Never';
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return 'Never';
  const diff = Math.max(0, nowMs - then);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  const date = new Date(then);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * Groups a card number for display. Amex-style 15 digits become 4-6-5, others
 * groups of four. Values with characters other than digits, spaces and dashes
 * are returned unchanged. Display only: copy must use the raw stored value.
 */
export function formatCardNumber(value: string): string {
  if (!/^[\d\s-]*$/.test(value)) return value;
  const digits = value.replace(/[\s-]/g, '');
  if (!digits) return value;
  if (digits.length === 15) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 10)} ${digits.slice(10)}`;
  }
  return digits.replace(/(\d{4})(?=\d)/g, '$1 ');
}

/** Unambiguous absolute date such as "3 Dec 2026". */
export function formatAbsoluteDate(iso: string | undefined): string {
  if (!iso) return '';
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  return new Date(time).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}
