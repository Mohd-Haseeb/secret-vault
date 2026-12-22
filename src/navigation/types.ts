import { EntryKind, SecretDraft } from '../types';

/**
 * Every screen route. App.tsx registers them; screens import this type from
 * here (not from App.tsx) to avoid an import cycle.
 */
export type RootStackParamList = {
  VaultList: { focusSearch?: boolean } | undefined;
  /** `showWifiQr` opens the Wi-Fi "Share network" sheet (vault list long-press action). */
  SecretDetail: { secretID: string; showWifiQr?: boolean };
  SecretEditor:
    | {
        draft?: SecretDraft;
        /** Start a new entry of this template. Ignored when `draft` is set. */
        kind?: EntryKind;
        /** Set when the editor was opened from an autofill pending save. */
        pendingSaveId?: string;
        /** Set by TotpScan via navigate(..., { merge: true }); the editor applies it to `draft.totp`. */
        scannedTotp?: string;
        /** Set by TotpScan's "Enter key manually" (merge): opens the setup-key field. */
        totpManual?: boolean;
      }
    | undefined;
  Settings: undefined;
  /** Set, change or remove the vault password, and its biometrics switch. */
  VaultPassword: undefined;
  /** Guided move to a new phone. `role` skips the "which phone is this?" step. */
  MovePhone: { role?: 'old' | 'new' } | undefined;
  /** Printable recovery sheet (no secrets on it). */
  EmergencySheet: undefined;
  /**
   * Scan an otpauth:// QR code; hands the URI back as SecretEditor's `scannedTotp` param (merge).
   * `mode: 'import'` scans Google Authenticator export codes and goes on to TotpImport instead.
   */
  TotpScan: { mode?: 'import' } | undefined;
  /**
   * Review accounts from a Google Authenticator export. The parsed accounts (secrets) are held in
   * src/vault/totpImportSession.ts, never in route params.
   */
  TotpImport: undefined;
  PasswordGenerator: undefined;
  PasswordHealth: undefined;
  /** Duplicate logins to review and merge. */
  Duplicates: undefined;
  /** `section: 'restore'` puts Restore first (empty vault → "Restore from a backup"). */
  Backup: { section?: 'restore' | 'check' } | undefined;
  /** Import from another password manager. Safe to navigate to from onboarding. */
  Import: undefined;
  /** Review logins added or edited in the Chrome extension (changes file) and apply them. */
  BrowserChanges: undefined;
  /** Soft-deleted entries (Recently Deleted / Trash, auto-purged after 30 days). */
  Trash: undefined;
  /** First-run setup flow (src/screens/onboarding). Also reachable from Settings → About. */
  Onboarding: undefined;
};

/**
 * Deep links (scheme `secretvault://`), used by Android shortcuts, the Quick
 * Settings tile and the autofill save flow:
 *   secretvault://search          -> VaultList { focusSearch: true }
 *   secretvault://new/<kind>      -> SecretEditor { kind }
 *   secretvault://generate        -> PasswordGenerator
 *   secretvault://pending-save    -> VaultList (the pending-save sheet shows itself)
 */
export const DEEP_LINK_PREFIX = 'secretvault://';
