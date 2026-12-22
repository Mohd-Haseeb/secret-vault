/**
 * The accounts scanned from a Google Authenticator export, between the scanner and the review
 * screen. They are 2FA secrets, so they live here in memory and never in route params or storage.
 * The flow's screens drop them on lock, on leaving the flow and after saving.
 */
import type { TotpParams } from '../types';
import type { MigrationPayload, SkippedAccount } from './totpMigration';

export type ImportSession = {
  accounts: TotpParams[];
  skipped: SkippedAccount[];
  /** Export QR codes read so far, and how many the export has (both 0 without an export code). */
  scannedParts: number;
  totalParts: number;
};

let parts = new Map<number, MigrationPayload>();
let singles: TotpParams[] = [];

const fingerprint = (payload: MigrationPayload) => JSON.stringify([payload.accounts, payload.skipped]);

/**
 * `duplicate`: this code of the export was read before. `otherExport`: it belongs to a
 * different export, which would mix two lists; it is not added.
 */
export function addMigrationPayload(payload: MigrationPayload): 'added' | 'duplicate' | 'otherExport' {
  const first = parts.values().next().value;
  if (first && (first.batchId !== payload.batchId || first.batchSize !== payload.batchSize)) {
    return 'otherExport';
  }
  const existing = parts.get(payload.batchIndex);
  if (existing) return fingerprint(existing) === fingerprint(payload) ? 'duplicate' : 'otherExport';
  parts.set(payload.batchIndex, payload);
  return 'added';
}

/** An ordinary otpauth://totp code scanned during the import. */
export function addScannedAccount(params: TotpParams): 'added' | 'duplicate' {
  const same = singles.some(
    (item) => item.secret === params.secret && item.issuer === params.issuer && item.account === params.account,
  );
  if (same) return 'duplicate';
  singles.push(params);
  return 'added';
}

export function readImportSession(): ImportSession {
  const ordered = [...parts.values()].sort((a, b) => a.batchIndex - b.batchIndex);
  return {
    accounts: [...ordered.flatMap((part) => part.accounts), ...singles],
    skipped: ordered.flatMap((part) => part.skipped),
    scannedParts: parts.size,
    totalParts: ordered[0]?.batchSize ?? 0,
  };
}

export function clearImportSession(): void {
  parts = new Map();
  singles = [];
}
