import { EntryField, SecretDraft } from '../types';

export type ImportSource =
  | 'google'
  | 'apple'
  | 'bitwarden'
  | 'onepassword'
  | 'lastpass'
  | 'keepass'
  | 'proton'
  | 'generic';

export type ImportItemKind = 'login' | 'note' | 'card' | 'sshKey' | 'bank';

/** One entry as read from a file, before duplicate checks. Contains plaintext secrets. */
export type ImportItem = {
  kind: ImportItemKind;
  label: string;
  /** Raw URL text (may hold several, separated by whitespace/commas). */
  urls: string;
  username: string;
  /** Password, note body (secure notes), card number, SSH private key, or bank account. */
  secret: string;
  notes: string;
  /** otpauth:// URI (normalized) or ''. */
  totp: string;
  folder: string;
  tags: string[];
  favorite: boolean;
  card?: { holder: string; expMonth: string; expYear: string; code: string };
  /** Non-secret template/custom fields. */
  fields?: EntryField[];
  /** Secret template/custom fields (stored encrypted in SecureStore). */
  secretFields?: EntryField[];
};

export type ImportSkipReason = 'identity' | 'unsupported' | 'empty';

export type ParsedImport = {
  source: ImportSource;
  items: ImportItem[];
  /** Counts of records not turned into items. */
  skipped: Record<ImportSkipReason, number>;
  /** Custom fields not imported (hidden ones, or any in CSV where hidden cannot be told apart). */
  droppedFields: number;
  /** TOTP values that weren't valid otpauth/base32 secrets and were left out. */
  invalidTotp: number;
};

export type ImportPlanItem = { draft: SecretDraft; pinned: boolean };

export type ImportPreview = {
  /** Detected (or chosen) source. `null` = couldn't tell; ask the user to pick. */
  source: ImportSource | null;
  logins: number;
  notes: number;
  cards: number;
  sshKeys?: number;
  banks?: number;
  duplicates: number;
  /** Skipped records with a human-readable reason. */
  skipped: { reason: string; count: number }[];
  skippedTotal: number;
  droppedFields: number;
  invalidTotp: number;
  /** logins + notes + cards + sshKeys + banks: what "Import" will add. */
  importable: number;
};

export type ImportSummary = {
  source: ImportSource;
  imported: number;
  logins: number;
  notes: number;
  cards: number;
  sshKeys?: number;
  banks?: number;
  duplicates: number;
  skippedTotal: number;
  /** Items whose name was taken and got a " (2)" style suffix. */
  renamed: number;
};

export type ImportErrorCode = 'encrypted' | 'unrecognized' | 'empty' | 'invalid';

export class ImportError extends Error {
  readonly code: ImportErrorCode;

  constructor(code: ImportErrorCode, message: string) {
    super(message);
    this.name = 'ImportError';
    this.code = code;
  }
}
