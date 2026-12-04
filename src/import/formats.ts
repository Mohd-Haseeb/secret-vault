import type { EntryField } from '../types';
import { detectDelimiter, parseCsv } from './csv';
import { normalizeTotpInput, websitesFromUrls } from './normalize';
import {
  ImportError,
  ImportItem,
  ImportSkipReason,
  ImportSource,
  ParsedImport,
} from './types';

export type ImportSourceInfo = {
  source: ImportSource;
  name: string;
  /** One-line "how to export" hint. */
  hint: string;
};

export const IMPORT_SOURCES: readonly ImportSourceInfo[] = [
  { source: 'google', name: 'Google Password Manager / Chrome', hint: 'passwords.google.com → Settings → Export passwords (CSV)' },
  { source: 'apple', name: 'Apple Passwords / iCloud Keychain', hint: 'Passwords app → File → Export All Passwords (CSV)' },
  { source: 'bitwarden', name: 'Bitwarden', hint: 'Tools → Export vault → .json or .csv (not encrypted)' },
  { source: 'onepassword', name: '1Password', hint: 'Export as CSV from the desktop app (File → Export)' },
  { source: 'lastpass', name: 'LastPass', hint: 'Advanced options → Export (CSV)' },
  { source: 'keepass', name: 'KeePass / KeePassXC', hint: 'Database → Export to CSV' },
  { source: 'proton', name: 'Proton Pass', hint: 'Settings → Export (CSV)' },
  { source: 'generic', name: 'Other (CSV)', hint: 'Any CSV with name, url, username and password columns' },
];

export function importSourceName(source: ImportSource): string {
  return IMPORT_SOURCES.find((item) => item.source === source)?.name ?? source;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function emptySkipped(): Record<ImportSkipReason, number> {
  return { identity: 0, unsupported: 0, empty: 0 };
}

function newParsed(source: ImportSource): ParsedImport {
  return { source, items: [], skipped: emptySkipped(), droppedFields: 0, invalidTotp: 0 };
}

function isTruthy(value: string | undefined | null): boolean {
  return /^(1|true|yes|y)$/i.test((value ?? '').trim());
}

function splitTags(raw: string): string[] {
  return raw
    .split(/[,;]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function blankItem(kind: ImportItem['kind']): ImportItem {
  return {
    kind,
    label: '',
    urls: '',
    username: '',
    secret: '',
    notes: '',
    totp: '',
    folder: '',
    tags: [],
    favorite: false,
  };
}

/** Adds a login/note/card to the result, counting empties and bad TOTPs. */
function pushItem(result: ParsedImport, item: ImportItem, rawTotp: string, account: string) {
  if (item.kind === 'login' && rawTotp.trim()) {
    const totp = normalizeTotpInput(rawTotp, item.label || undefined, account || undefined);
    if (totp) item.totp = totp;
    else result.invalidTotp += 1;
  }
  const hasContent =
    item.kind === 'login'
      ? item.secret.length > 0 || item.notes.trim().length > 0
      : item.secret.trim().length > 0 || item.notes.trim().length > 0;
  if (!hasContent) {
    result.skipped.empty += 1;
    return;
  }
  result.items.push(item);
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

const COLUMN_ALIASES = {
  label: ['title', 'name'],
  url: ['url', 'login_uri', 'website', 'web site', 'uri', 'login url', 'address', 'site'],
  username: ['username', 'login_username', 'user name', 'login name', 'login', 'user', 'email', 'e-mail'],
  password: ['password', 'login_password', 'pass'],
  notes: ['notes', 'note', 'extra', 'comments'],
  totp: ['totp', 'otpauth', 'login_totp', 'otp', 'one-time password', 'otpauth url'],
  folder: ['folder', 'group', 'grouping', 'vault'],
  tags: ['tags'],
} as const;

function headerIndex(header: string[]): Map<string, number> {
  const map = new Map<string, number>();
  header.forEach((name, index) => {
    const key = name.replace(/^﻿/, '').trim().toLowerCase();
    if (key && !map.has(key)) map.set(key, index);
  });
  return map;
}

/** Looks at the header row only. Returns null when nothing recognisable is there. */
export function detectCsvSource(header: string[]): ImportSource | null {
  const h = new Set(headerIndex(header).keys());
  const has = (...names: string[]) => names.every((name) => h.has(name));
  const hasAny = (names: readonly string[]) => names.some((name) => h.has(name));

  if (has('type', 'name', 'vault') && (h.has('email') || h.has('createtime'))) return 'proton';
  if (has('login_uri') || has('login_password') || (has('folder', 'favorite', 'type', 'name'))) return 'bitwarden';
  if (has('extra', 'grouping') && has('url', 'password')) return 'lastpass';
  if (has('group', 'title', 'password')) return 'keepass';
  if (has('title', 'password') && (hasAny(['favorite', 'archived', 'tags', 'type']))) return 'onepassword';
  if (has('title', 'url', 'username', 'password') && (h.has('otpauth') || h.has('notes'))) return 'apple';
  if (has('name', 'url', 'username', 'password')) return 'google';
  if (hasAny(COLUMN_ALIASES.password) && (hasAny(COLUMN_ALIASES.label) || hasAny(COLUMN_ALIASES.url) || hasAny(COLUMN_ALIASES.username))) {
    return 'generic';
  }
  return null;
}

function parseCsvItems(text: string, source: ImportSource): ParsedImport {
  const rows = parseCsv(text, Infinity, detectDelimiter(text));
  const result = newParsed(source);
  if (rows.length === 0) throw new ImportError('empty', 'The file is empty.');
  const header = rows[0];
  const index = headerIndex(header);
  const hasAnyColumn = (names: readonly string[]) => names.some((name) => index.has(name));
  if (
    !hasAnyColumn(COLUMN_ALIASES.password) &&
    !hasAnyColumn(COLUMN_ALIASES.notes) &&
    !index.has('type')
  ) {
    throw new ImportError('unrecognized', 'No password column found.');
  }

  const get = (row: string[], names: readonly string[]): string => {
    for (const name of names) {
      const column = index.get(name);
      if (column === undefined) continue;
      const value = row[column];
      if (value !== undefined && value.trim() !== '') return value;
    }
    return '';
  };
  const typeColumn = index.get('type');

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    if (row.every((cell) => cell.trim() === '')) continue;

    let kind: ImportItem['kind'] = 'login';
    const rawType = typeColumn !== undefined ? (row[typeColumn] ?? '').trim().toLowerCase() : '';
    let url = get(row, COLUMN_ALIASES.url);
    if (rawType.includes('identity')) {
      result.skipped.identity += 1;
      continue;
    }
    if (rawType.includes('card') || rawType === 'custom' || rawType.includes('passport')) {
      result.skipped.unsupported += 1;
      continue;
    }
    if (rawType.includes('ssh')) {
      const sshSecret = get(row, [
        ...COLUMN_ALIASES.password,
        'private key',
        'private_key',
        'privatekey',
        'key',
      ]);
      if (!sshSecret.trim()) {
        result.skipped.empty += 1;
        continue;
      }
      kind = 'sshKey';
      const item = blankItem('sshKey');
      item.label = get(row, COLUMN_ALIASES.label).trim();
      item.notes = get(row, COLUMN_ALIASES.notes).replace(/\r\n?/g, '\n');
      item.folder = get(row, COLUMN_ALIASES.folder).trim();
      item.tags = splitTags(get(row, COLUMN_ALIASES.tags));
      item.favorite = isTruthy(get(row, ['favorite', 'fav']));
      item.urls = url;
      item.username = get(row, COLUMN_ALIASES.username).trim();
      item.secret = sshSecret;
      const publicKey = get(row, ['public key', 'public_key', 'publickey']).trim();
      const fingerprint = get(row, ['fingerprint']).trim();
      const passphrase = get(row, ['passphrase']);
      const fields: EntryField[] = [];
      if (publicKey) fields.push({ key: 'publicKey', label: 'Public key', value: publicKey });
      if (fingerprint) fields.push({ key: 'fingerprint', label: 'Fingerprint', value: fingerprint });
      if (fields.length > 0) item.fields = fields;
      if (passphrase.trim()) {
        item.secretFields = [{ key: 'passphrase', label: 'Key passphrase', value: passphrase }];
      }
      if (get(row, ['fields']).trim()) result.droppedFields += 1;
      pushItem(result, item, '', '');
      continue;
    }
    if (rawType.includes('bank')) {
      const bankSecret = get(row, [
        ...COLUMN_ALIASES.password,
        'account number',
        'account_number',
        'iban',
        'account',
      ]);
      if (!bankSecret.trim()) {
        result.skipped.empty += 1;
        continue;
      }
      const item = blankItem('bank');
      item.label = get(row, COLUMN_ALIASES.label).trim();
      item.notes = get(row, COLUMN_ALIASES.notes).replace(/\r\n?/g, '\n');
      item.folder = get(row, COLUMN_ALIASES.folder).trim();
      item.tags = splitTags(get(row, COLUMN_ALIASES.tags));
      item.favorite = isTruthy(get(row, ['favorite', 'fav']));
      item.urls = url;
      item.secret = bankSecret;
      const holder = get(row, ['holder', 'account holder', 'account_holder']).trim();
      const bankName = get(row, ['bank name', 'bank_name', 'bank']).trim();
      const routing = get(row, ['routing', 'swift', 'bic']).trim();
      const pin = get(row, ['pin']);
      const fields: EntryField[] = [];
      if (holder) fields.push({ key: 'holder', label: 'Account holder', value: holder });
      if (bankName) fields.push({ key: 'bankName', label: 'Bank name', value: bankName });
      if (routing) fields.push({ key: 'routing', label: 'Routing / SWIFT / BIC', value: routing });
      if (fields.length > 0) item.fields = fields;
      if (pin.trim()) {
        item.secretFields = [{ key: 'pin', label: 'PIN', value: pin }];
      }
      if (get(row, ['fields']).trim()) result.droppedFields += 1;
      pushItem(result, item, '', '');
      continue;
    }
    if (rawType.includes('note')) kind = 'note';
    if (source === 'lastpass' && url.trim().toLowerCase() === 'http://sn') {
      kind = 'note';
      url = '';
    }

    const item = blankItem(kind);
    item.label = get(row, COLUMN_ALIASES.label).trim();
    item.notes = get(row, COLUMN_ALIASES.notes).replace(/\r\n?/g, '\n');
    item.folder = get(row, COLUMN_ALIASES.folder).trim();
    item.tags = splitTags(get(row, COLUMN_ALIASES.tags));
    item.favorite = isTruthy(get(row, ['favorite', 'fav']));

    if (kind === 'note') {
      item.secret = item.notes;
      item.notes = '';
      pushItem(result, item, '', '');
      continue;
    }

    item.urls = url;
    item.username = get(row, COLUMN_ALIASES.username).trim();
    item.secret = get(row, COLUMN_ALIASES.password);
    if (get(row, ['fields']).trim()) result.droppedFields += 1;
    pushItem(result, item, get(row, COLUMN_ALIASES.totp), item.username);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Bitwarden JSON
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function customFieldKey(name: string, index: number, used: Set<string>): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  const base = slug ? `custom_${slug}` : `custom_${index + 1}`;
  let key = base;
  let n = 2;
  while (used.has(key)) {
    key = `${base}_${n}`;
    n += 1;
  }
  used.add(key);
  return key;
}

function parseBitwardenJson(text: string): ParsedImport {
  let data: unknown;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    throw new ImportError('invalid', 'That file is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new ImportError('unrecognized', 'Unrecognized file.');
  }
  const root = data as Json;
  if (root.encrypted === true) {
    throw new ImportError(
      'encrypted',
      'This Bitwarden export is encrypted. Export it again as an unencrypted .json or .csv file.',
    );
  }
  if (!Array.isArray(root.items)) {
    throw new ImportError('unrecognized', 'Not a Bitwarden export.');
  }

  const folders = new Map<string, string>();
  if (Array.isArray(root.folders)) {
    for (const folder of root.folders as Json[]) {
      if (folder && typeof folder === 'object') folders.set(str(folder.id), str(folder.name));
    }
  }

  const result = newParsed('bitwarden');
  for (const raw of root.items as unknown[]) {
    if (!raw || typeof raw !== 'object') {
      result.skipped.unsupported += 1;
      continue;
    }
    const entry = raw as Json;
    const type = Number(entry.type);
    if (type === 4) {
      result.skipped.identity += 1;
      continue;
    }
    if (type !== 1 && type !== 2 && type !== 3 && type !== 5) {
      result.skipped.unsupported += 1;
      continue;
    }

    // Custom fields: visible ones go to fields (and notes for backward compatibility);
    // hidden ones (type === 1) go to encrypted secretFields (never plaintext notes).
    const fieldLines: string[] = [];
    const secretLines: string[] = [];
    const customFields: EntryField[] = [];
    const customSecretFields: EntryField[] = [];
    const usedFieldKeys = new Set<string>();
    const usedSecretKeys = new Set<string>();
    if (Array.isArray(entry.fields)) {
      for (const field of entry.fields as Json[]) {
        if (!field || typeof field !== 'object') continue;
        const name = str(field.name).trim();
        const value = typeof field.value === 'string' ? field.value : '';
        if (!value) continue;
        const line = name ? `${name}: ${value}` : value;
        if (Number(field.type) === 1) {
          secretLines.push(line);
          customSecretFields.push({
            key: customFieldKey(name, customSecretFields.length, usedSecretKeys),
            label: name || 'Hidden field',
            value,
          });
        } else if (Number(field.type) !== 3) {
          fieldLines.push(line);
          customFields.push({
            key: customFieldKey(name, customFields.length, usedFieldKeys),
            label: name || 'Custom field',
            value,
          });
        }
      }
    }

    const itemKind: ImportItem['kind'] =
      type === 1 ? 'login' : type === 2 ? 'note' : type === 3 ? 'card' : 'sshKey';
    const item = blankItem(itemKind);
    item.label = str(entry.name).trim();
    item.folder = folders.get(str(entry.folderId)) ?? '';
    item.favorite = entry.favorite === true;
    const baseNotes = str(entry.notes).replace(/\r\n?/g, '\n');

    if (type === 2) {
      // The note body is the secret value, so hidden fields can live there too.
      item.secret = [baseNotes, ...fieldLines, ...secretLines].filter(Boolean).join('\n');
      pushItem(result, item, '', '');
      continue;
    }

    if (type === 3) {
      const card = (entry.card && typeof entry.card === 'object' ? entry.card : {}) as Json;
      item.secret = str(card.number).replace(/\s+/g, ' ').trim();
      item.card = {
        holder: str(card.cardholderName).trim(),
        expMonth: str(card.expMonth).trim(),
        expYear: str(card.expYear).trim(),
        code: str(card.code).trim(),
      };
      const brand = str(card.brand).trim();
      item.notes = [baseNotes, brand && `Card brand: ${brand}`, ...fieldLines]
        .filter(Boolean)
        .join('\n');
      if (customFields.length > 0) item.fields = customFields;
      if (customSecretFields.length > 0) item.secretFields = customSecretFields;
      pushItem(result, item, '', '');
      continue;
    }

    if (type === 5) {
      const ssh = (entry.sshKey && typeof entry.sshKey === 'object' ? entry.sshKey : {}) as Json;
      item.secret = str(ssh.privateKey).trim();
      const fields: EntryField[] = [];
      const publicKey = str(ssh.publicKey).trim();
      const fingerprint = str(ssh.keyFingerprint || ssh.fingerprint).trim();
      if (publicKey) fields.push({ key: 'publicKey', label: 'Public key', value: publicKey });
      if (fingerprint) fields.push({ key: 'fingerprint', label: 'Fingerprint', value: fingerprint });
      fields.push(...customFields);
      if (fields.length > 0) item.fields = fields;

      const secretFields: EntryField[] = [];
      const passphrase = str(ssh.passphrase);
      if (passphrase.trim()) {
        secretFields.push({ key: 'passphrase', label: 'Key passphrase', value: passphrase });
      }
      secretFields.push(...customSecretFields);
      if (secretFields.length > 0) item.secretFields = secretFields;

      item.notes = [baseNotes, ...fieldLines].filter(Boolean).join('\n');
      pushItem(result, item, '', '');
      continue;
    }

    const login = (entry.login && typeof entry.login === 'object' ? entry.login : {}) as Json;
    const uris: string[] = [];
    if (Array.isArray(login.uris)) {
      for (const uri of login.uris as Json[]) {
        const value = uri && typeof uri === 'object' ? str(uri.uri) : '';
        if (value) uris.push(value);
      }
    }
    item.urls = uris.join(' ');
    item.username = str(login.username).trim();
    item.secret = str(login.password);
    item.notes = [baseNotes, ...fieldLines].filter(Boolean).join('\n');
    if (customFields.length > 0) item.fields = customFields;
    if (customSecretFields.length > 0) item.secretFields = customSecretFields;
    pushItem(result, item, str(login.totp), item.username);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

function looksLikeJson(text: string): boolean {
  const first = text.replace(/^﻿/, '').trimStart()[0];
  return first === '{' || first === '[';
}

/**
 * Detects the source from the file's structure. Throws ImportError('encrypted')
 * for encrypted Bitwarden exports; returns null when nothing is recognisable.
 */
export function detectImportSource(text: string): ImportSource | null {
  if (looksLikeJson(text)) {
    try {
      const data = JSON.parse(text.replace(/^﻿/, '')) as Json;
      if (data && typeof data === 'object') {
        if (data.encrypted === true) {
          throw new ImportError(
            'encrypted',
            'This Bitwarden export is encrypted. Export it again as an unencrypted .json or .csv file.',
          );
        }
        if (Array.isArray(data.items)) return 'bitwarden';
      }
    } catch (error) {
      if (error instanceof ImportError) throw error;
    }
    return null;
  }
  // Only the header decides; don't parse a large export twice.
  const rows = parseCsv(text, 1, detectDelimiter(text));
  return rows.length > 0 ? detectCsvSource(rows[0]) : null;
}

/**
 * Parses an export into import items. With no `source` the format is detected;
 * throws ImportError('unrecognized') if it can't be. A given `source` overrides
 * CSV detection (column names are still matched case-insensitively).
 */
export function parseImportText(text: string, source?: ImportSource): ParsedImport {
  if (!text.trim()) throw new ImportError('empty', 'The file is empty.');
  if (looksLikeJson(text)) return parseBitwardenJson(text);
  const detected = source ?? detectImportSource(text);
  if (!detected) throw new ImportError('unrecognized', "Secret Vault doesn’t recognise this file.");
  return parseCsvItems(text, detected);
}

export { websitesFromUrls };
