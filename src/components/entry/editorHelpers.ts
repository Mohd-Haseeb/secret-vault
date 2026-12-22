import type { TextInputProps } from 'react-native';
import { EntryField, EntryKind } from '../../types';
import { RECOVERY_CODES_KEY } from '../../vault/recoveryCodes';
import { ENTRY_TEMPLATES } from '../../vault/templates';

/** Opt out of OS / third-party autofill so other managers don't fill our own form. */
export const noAutofill: Pick<TextInputProps, 'autoComplete' | 'importantForAutofill'> = {
  autoComplete: 'off',
  importantForAutofill: 'no',
};

/** Keys defined by any built-in entry template (non-secret and secret). */
export const ALL_TEMPLATE_FIELD_KEYS = new Set(
  Object.values(ENTRY_TEMPLATES).flatMap((t) => t.fields.map((f) => f.key)),
);

export const ALL_TEMPLATE_SECRET_KEYS = new Set([
  ...Object.values(ENTRY_TEMPLATES).flatMap((t) => t.secretFields.map((f) => f.key)),
  // Logins only, with its own editor area rather than a template input.
  RECOVERY_CODES_KEY,
]);

/** Keeps custom fields (and current template fields) while dropping stale template keys from another kind. */
export function isCustomOrTemplateField(
  key: string,
  currentTemplateKeys: ReadonlySet<string>,
  allTemplateKeys: ReadonlySet<string>,
): boolean {
  return currentTemplateKeys.has(key) || key.startsWith('custom_') || !allTemplateKeys.has(key);
}

/** Editor inputs that can block a save, in the order they appear on screen. */
export type EditorIssueField = 'label' | 'secret' | 'ssid' | 'website' | 'totp';

export type EditorIssue = { field: EditorIssueField; message: string };

export const WEBSITE_ERROR = 'Enter a domain like github.com or an app ID like com.instagram.android.';
export const TOTP_ERROR = 'Not a valid 2FA setup key or otpauth:// link.';

type IssueInput = {
  kind: EntryKind;
  label: string;
  duplicateLabel: boolean;
  /** The primary value (password, key, note…) is required for this entry. */
  needsPrimary: boolean;
  primaryLabel: string;
  secret: string;
  ssid: string;
  /** Something is typed in "Add website" that isn't a domain or app ID. */
  typedWebsiteInvalid: boolean;
  /** The 2FA key field holds something that doesn't parse (and the kind has 2FA). */
  totpInvalid: boolean;
};

/**
 * Every reason the draft can't be saved, in on-screen order, so a failed save
 * can scroll to, focus and announce the first one.
 */
export function findEditorIssues(input: IssueInput): EditorIssue[] {
  const labelIssue: EditorIssue | null = input.duplicateLabel
    ? { field: 'label', message: 'An entry with this name already exists.' }
    : !input.label.trim()
      ? { field: 'label', message: 'Name is required.' }
      : null;
  const secretIssue: EditorIssue | null =
    input.needsPrimary && !input.secret.trim()
      ? { field: 'secret', message: `${input.primaryLabel} is required.` }
      : null;
  const ssidIssue: EditorIssue | null =
    input.kind === 'wifi' && !input.ssid.trim()
      ? { field: 'ssid', message: 'Network name is required.' }
      : null;
  // A card shows its number right under the name; Wi-Fi shows the network name first.
  const ordered =
    input.kind === 'card'
      ? [labelIssue, secretIssue, ssidIssue]
      : [labelIssue, ssidIssue, secretIssue];
  return [
    ...ordered,
    input.typedWebsiteInvalid ? { field: 'website' as const, message: WEBSITE_ERROR } : null,
    input.totpInvalid ? { field: 'totp' as const, message: TOTP_ERROR } : null,
  ].filter((issue): issue is EditorIssue => issue !== null);
}

/** Distinct usernames, most used first (ties alphabetical). Case-sensitive, trimmed. */
export function rankUsernames(usernames: (string | undefined)[]): string[] {
  const counts = new Map<string, number>();
  for (const raw of usernames) {
    const name = raw?.trim();
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name]) => name);
}

/**
 * Usernames to offer under the username field: the most used ones containing
 * what is typed (case-insensitive), never the exact value already there.
 */
export function usernameSuggestions(ranked: string[], typed: string, max: number): string[] {
  const query = typed.trim().toLocaleLowerCase();
  const out: string[] = [];
  for (const name of ranked) {
    if (out.length >= max) break;
    const lower = name.toLocaleLowerCase();
    if (lower === query) continue;
    if (query && !lower.includes(query)) continue;
    out.push(name);
  }
  return out;
}
