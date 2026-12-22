/**
 * The decrypted backup payload and the metadata-only view the popup works with.
 * Parsing ports the app's src/backup/backupData.ts `parseBackupPayload`, but is stricter: one
 * malformed entry rejects the whole file here, while a restore on the phone leaves it out and
 * says so.
 */
import { matchesWebHost, webDomains } from './sites';

export type EntryField = { key: string; label: string; value: string };

/** Password-health warnings, as in the app's src/types.ts. */
export type HealthIssue = 'weak' | 'common' | 'reused' | 'old';

const HEALTH_ISSUES: readonly HealthIssue[] = ['weak', 'common', 'reused', 'old'];

export type VaultEntry = {
  id: string;
  label: string;
  kind: EntryKind;
  username?: string;
  websites: string[];
  appCertKeys: string[];
  tags: string[];
  collection?: string;
  notes?: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  /** When the primary value last changed; falls back to createdAt (app rule). */
  passwordChangedAt?: string;
  /** Health warnings dismissed on the phone; cleared when the password changes. */
  healthIgnored?: HealthIssue[];
  /** Changed in this browser and not yet on the phone. */
  pending?: boolean;
  /** Non-secret template fields (card holder, SSID…). */
  fields: EntryField[];
  /** The primary secret (password, card number, note body…). Empty for code-only logins. */
  secret: string;
  secretFields: EntryField[];
  /** otpauth:// URI or null. */
  totp: string | null;
};

export type VaultPayload = {
  exportedAt: string;
  appVersion: string;
  entries: VaultEntry[];
  /** Ids of browser changes the app has applied or discarded (optional, additive). */
  handledChanges: string[];
};

/** Most handled-change ids read from one backup. */
const MAX_HANDLED = 2000;

export type EntryKind =
  | 'login'
  | 'card'
  | 'wifi'
  | 'apiKey'
  | 'sshKey'
  | 'bank'
  | 'identity'
  | 'note'
  | 'secret'
  | 'passkey';

/** Titles and primary-value labels, as in the app's src/vault/templates.ts. */
export const KINDS: Record<EntryKind, { title: string; primaryLabel: string }> = {
  login: { title: 'Login', primaryLabel: 'Password' },
  card: { title: 'Payment card', primaryLabel: 'Card number' },
  wifi: { title: 'Wi-Fi', primaryLabel: 'Password' },
  apiKey: { title: 'API key', primaryLabel: 'Key' },
  sshKey: { title: 'SSH key', primaryLabel: 'Private key' },
  bank: { title: 'Bank account', primaryLabel: 'Account number / IBAN' },
  identity: { title: 'ID document', primaryLabel: 'Document number' },
  note: { title: 'Secure note', primaryLabel: 'Note' },
  secret: { title: 'Other secret', primaryLabel: 'Secret value' },
  passkey: { title: 'Passkey', primaryLabel: 'Private key' },
};

const ID_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const optStr = (v: unknown): string | undefined => (isStr(v) ? v : undefined);
const strArray = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every(isStr) ? v : undefined;
const isField = (f: unknown): f is EntryField =>
  isObj(f) && isStr(f.key) && isStr(f.label) && isStr(f.value);

function resolveKind(kind: unknown, username?: string, websites?: string[]): EntryKind {
  if (isStr(kind) && Object.prototype.hasOwnProperty.call(KINDS, kind)) return kind as EntryKind;
  const loginData = (username?.trim().length ?? 0) > 0 || (websites?.length ?? 0) > 0;
  return loginData ? 'login' : 'secret';
}

function appCertKeys(raw: unknown, websites: string[]): string[] {
  if (!isObj(raw)) return [];
  const allowed = new Set(websites.map((w) => w.trim().toLowerCase()));
  return Object.entries(raw)
    .filter(([pkg, hashes]) => allowed.has(pkg.trim().toLowerCase()) && Array.isArray(hashes))
    .map(([pkg]) => pkg.trim().toLowerCase());
}

function sanitizeEntry(raw: unknown): VaultEntry | null {
  if (!isObj(raw) || !isObj(raw.summary) || !isStr(raw.secret)) return null;
  const s = raw.summary;
  if (
    !isStr(s.id) ||
    !ID_PATTERN.test(s.id) ||
    !isStr(s.label) ||
    !isStr(s.createdAt) ||
    !isStr(s.updatedAt)
  ) {
    return null;
  }
  const username = optStr(s.username);
  const websites = strArray(s.websites) ?? [];
  const kind = resolveKind(s.kind, username, websites);
  const fields = Array.isArray(s.fields) ? s.fields.filter(isField) : [];
  if (kind === 'passkey') {
    const keys = new Set(fields.map((f) => (f.value ? f.key : '')));
    if (!raw.secret || !keys.has('rpId') || !keys.has('credentialId') || !keys.has('userHandle')) {
      return null;
    }
  }
  const hasTotp = s.hasTotp === true;
  const totp = isStr(raw.totp) && raw.totp ? raw.totp : null;
  const ignored = strArray(s.healthIgnored);
  const healthIgnored = HEALTH_ISSUES.filter((issue) => ignored?.includes(issue));
  return {
    id: s.id,
    label: s.label,
    kind,
    username,
    websites,
    appCertKeys: appCertKeys(s.appCerts, websites),
    tags: Array.isArray(s.tags) ? s.tags.filter(isStr) : [],
    collection: optStr(s.collection),
    notes: optStr(s.notes),
    pinned: s.pinned === true,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    passwordChangedAt: optStr(s.passwordChangedAt),
    ...(healthIgnored.length > 0 ? { healthIgnored } : {}),
    fields,
    // A code-only login (codeOnly with hasTotp) stores no password.
    secret: s.codeOnly === true && hasTotp ? '' : raw.secret,
    secretFields: Array.isArray(raw.secretFields) ? raw.secretFields.filter(isField) : [],
    totp,
  };
}

export function parsePayload(json: string): VaultPayload | null {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!isObj(parsed) || !Array.isArray(parsed.entries)) return null;
    const entries: VaultEntry[] = [];
    for (const raw of parsed.entries) {
      const entry = sanitizeEntry(raw);
      if (!entry) return null;
      entries.push(entry);
    }
    return {
      exportedAt: isStr(parsed.exportedAt) ? parsed.exportedAt : '',
      appVersion: isStr(parsed.appVersion) ? parsed.appVersion : '',
      entries,
      handledChanges: Array.isArray(parsed.handledChanges)
        ? parsed.handledChanges.filter(isStr).slice(0, MAX_HANDLED)
        : [],
    };
  } catch {
    return null;
  }
}

/** What the popup may see: no secret values, only whether they exist. */
export type EntrySummary = {
  id: string;
  label: string;
  kind: EntryKind;
  kindTitle: string;
  username?: string;
  /** Web domains only (app ids left out). */
  domains: string[];
  tags: string[];
  collection?: string;
  notes?: string;
  pinned: boolean;
  updatedAt: string;
  fields: EntryField[];
  primaryLabel: string;
  hasPrimary: boolean;
  secretFields: { key: string; label: string }[];
  hasTotp: boolean;
  /** A login that can be filled into a page. */
  fillable: boolean;
  /** Edited in this browser and not yet on the phone. */
  pending: boolean;
  /** Can be edited here (logins). */
  editable: boolean;
};

export function summarize(entry: VaultEntry): EntrySummary {
  const kind = KINDS[entry.kind];
  return {
    id: entry.id,
    label: entry.label,
    kind: entry.kind,
    kindTitle: kind.title,
    username: entry.username,
    domains: webDomains(entry.websites, entry.appCertKeys),
    tags: entry.tags,
    collection: entry.collection,
    notes: entry.notes,
    pinned: entry.pinned,
    updatedAt: entry.updatedAt,
    fields: entry.fields.filter((f) => f.value),
    primaryLabel: kind.primaryLabel,
    // Passkey private keys are never shown or copied, as in the app.
    hasPrimary: entry.kind !== 'passkey' && entry.secret.length > 0,
    secretFields: entry.secretFields.filter((f) => f.value).map(({ key, label }) => ({ key, label })),
    hasTotp: entry.totp !== null,
    fillable: entry.kind === 'login' && (entry.secret.length > 0 || !!entry.username || entry.totp !== null),
    pending: entry.pending === true,
    editable: entry.kind === 'login',
  };
}

/** Logins saved for `host` (exact domain or subdomain), pinned first, then by label. */
export function matchingLogins(entries: readonly VaultEntry[], host: string): VaultEntry[] {
  return entries
    .filter((e) => e.kind === 'login' && matchesWebHost(e.websites, host, e.appCertKeys))
    .sort(byPinnedThenLabel);
}

export function byPinnedThenLabel(a: Pick<VaultEntry, 'pinned' | 'label'>, b: Pick<VaultEntry, 'pinned' | 'label'>): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return a.label.localeCompare(b.label, undefined, { sensitivity: 'base' });
}

/** Multi-word search: every word must appear in the label, username, sites, tags or folder. */
export function searchEntries<T extends EntrySummary>(entries: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  const scored: { entry: T; score: number }[] = [];
  for (const entry of entries) {
    const label = entry.label.toLowerCase();
    const haystack = [
      label,
      entry.username ?? '',
      ...entry.domains,
      ...entry.tags,
      entry.collection ?? '',
      entry.kindTitle,
    ]
      .join(' ')
      .toLowerCase();
    if (!words.every((w) => haystack.includes(w))) continue;
    // Label prefix beats label substring beats anywhere else.
    const first = words[0] ?? '';
    const score = label.startsWith(first) ? 0 : label.includes(first) ? 1 : 2;
    scored.push({ entry, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || byPinnedThenLabel(a.entry, b.entry))
    .map((s) => s.entry);
}


/** "MM/YY" or "MM/YYYY" (the app's expiry format) as two-digit month and four-digit year. */
export function parseCardExpiry(raw: string | undefined): { month: string; year: string } | null {
  const match = /^(\d{1,2})\s*[/-]\s*(\d{2}|\d{4})$/.exec((raw ?? '').trim());
  if (!match) return null;
  const month = Number(match[1]);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  const y = match[2] ?? '';
  return { month: String(month).padStart(2, '0'), year: y.length === 2 ? `20${y}` : y };
}
