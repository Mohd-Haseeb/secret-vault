import { Platform } from 'react-native';
import type { SecretSummary } from '../../types';
import { resolveEntryKind } from '../templates';
import { isLoginEntry } from '../vaultHelpers';

export function warn(message: string, error: unknown) {
  console.warn(message, error);
}

/** Same rule as the native CredentialMatcher: host == w || host endsWith "."+w. */
export function hostMatches(host: string, site: string): boolean {
  return host === site || host.endsWith(`.${site}`);
}

/** The login a captured save belongs to: same username, saved for that site/app. */
export function findLoginForCapture(
  entries: readonly SecretSummary[],
  capture: { username: string; webDomain?: string | null; packageName?: string | null },
): SecretSummary | null {
  const host = (capture.webDomain ?? capture.packageName ?? '').toLowerCase();
  const username = capture.username.trim().toLowerCase();
  if (!host) {
    return null;
  }
  return (
    entries.find(
      (entry) =>
        resolveEntryKind(entry) === 'login' &&
        (entry.username ?? '').trim().toLowerCase() === username &&
        (entry.websites ?? []).some((site) => hostMatches(host, site)),
    ) ?? null
  );
}

/**
 * Logins copied to the native autofill store. Android keeps code-only logins
 * (2FA fills; the native side never offers their empty password); the iOS
 * extension only fills passwords, so it doesn't get them.
 */
export function mirrorsToAutofill(entry: SecretSummary): boolean {
  return isLoginEntry(entry) && !(Platform.OS === 'ios' && entry.codeOnly);
}
