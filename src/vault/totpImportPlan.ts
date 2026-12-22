/**
 * Where each imported 2FA account should go. Pure. Suggestions are deliberately cautious: a code
 * added to the wrong login is worse than an extra entry, so an ambiguous match gets a new one,
 * and a login that already has a code is left alone unless the user says otherwise.
 */
import type { SecretSummary, TotpImportItem, TotpParams } from '../types';
import { registrableName, uniqueCaptureLabel } from './labels';
import { resolveEntryKind } from './templates';

export type ImportRow = {
  key: string;
  params: TotpParams;
  /** The login this account clearly belongs to, or null. */
  matchId: string | null;
  /** Import this account. Off by default when its login already has a code. */
  include: boolean;
  /** The login to add the code to; null makes a new code-only entry. */
  targetId: string | null;
};

export type ImportPlan = {
  rows: ImportRow[];
  /** Exact repeats within the import that were merged away. */
  merged: number;
};

export function accountTitle(params: TotpParams): string {
  return params.issuer || params.account || 'Unnamed account';
}

const fold = (text: string) => text.toLocaleLowerCase().replace(/[\s\-_.,:;'"’()&+!/]+/g, '');

/** "github.com" -> "github"; "com.github.android" -> "github". */
function siteName(site: string): string | null {
  const parts = site.split('.');
  if (parts.length >= 3 && /^(com|org|net|io|me|de|app|co|tv)$/.test(parts[0])) return parts[1];
  return registrableName(site);
}

function issuerKeys(issuer: string): string[] {
  const keys = [fold(issuer)];
  if (issuer.includes('.') && !issuer.includes(' ')) keys.push(fold(registrableName(issuer) ?? ''));
  return keys.filter(Boolean);
}

function entryKeys(entry: SecretSummary): Set<string> {
  const keys = new Set<string>([fold(entry.label), fold(entry.label.replace(/\s*\([^)]*\)\s*$/, ''))]);
  for (const site of entry.websites ?? []) {
    keys.add(fold(site));
    keys.add(fold(siteName(site) ?? ''));
  }
  keys.delete('');
  return keys;
}

export function isLogin(entry: SecretSummary): boolean {
  return resolveEntryKind(entry) === 'login';
}

/** Logins whose name or website matches the issuer. */
export function loginsForIssuer(issuer: string | undefined, logins: readonly SecretSummary[]): SecretSummary[] {
  const keys = issuerKeys(issuer ?? '');
  if (keys.length === 0) return [];
  return logins.filter((entry) => {
    const own = entryKeys(entry);
    return keys.some((key) => own.has(key));
  });
}

/**
 * The one login an account clearly belongs to: the issuer's only login with the same username,
 * or the issuer's only login when either side has no username to compare.
 */
export function matchingLogin(params: TotpParams, logins: readonly SecretSummary[]): SecretSummary | null {
  const candidates = loginsForIssuer(params.issuer, logins);
  const account = (params.account ?? '').trim().toLocaleLowerCase();
  if (!account) return candidates.length === 1 ? candidates[0] : null;
  const sameUser = candidates.filter(
    (entry) => (entry.username ?? '').trim().toLocaleLowerCase() === account,
  );
  if (sameUser.length > 0) return sameUser.length === 1 ? sameUser[0] : null;
  return candidates.length === 1 && !candidates[0].username?.trim() ? candidates[0] : null;
}

const identity = (p: TotpParams) =>
  JSON.stringify([
    p.secret,
    p.algorithm,
    p.digits,
    p.period,
    (p.issuer ?? '').toLocaleLowerCase(),
    (p.account ?? '').toLocaleLowerCase(),
  ]);

export function planTotpImport(accounts: readonly TotpParams[], entries: readonly SecretSummary[]): ImportPlan {
  const unique = new Map<string, TotpParams>();
  for (const params of accounts) if (!unique.has(identity(params))) unique.set(identity(params), params);

  const logins = entries.filter(isLogin);
  const matched = [...unique.values()].map((params) => ({ params, match: matchingLogin(params, logins) }));
  const claims = new Map<string, number>();
  for (const { match } of matched) if (match) claims.set(match.id, (claims.get(match.id) ?? 0) + 1);

  const rows = matched.map(({ params, match }, index): ImportRow => {
    // Two accounts pointing at one login: neither is clearly its code.
    const clear = match && claims.get(match.id) === 1 ? match : null;
    return {
      key: String(index),
      params,
      matchId: clear?.id ?? null,
      targetId: clear?.id ?? null,
      include: !clear?.hasTotp,
    };
  });
  return { rows, merged: accounts.length - unique.size };
}

/** `base` if free, else "base (username)", "base 2", … (the capture rules, keeping `base`'s casing). */
export function uniqueImportLabel(
  base: string,
  username: string | undefined,
  taken: readonly { id: string; label: string }[],
): string {
  // `packageName` makes the capture labeller keep the name as it is instead of reading it as a domain.
  const label = uniqueCaptureLabel({ displayName: base, packageName: ' ', username }, taken);
  return label.toLocaleLowerCase().startsWith(base.toLocaleLowerCase()) ? base + label.slice(base.length) : label;
}

/** The chosen rows as import items, with names for new entries that don't collide. */
export function buildImportItems(rows: readonly ImportRow[], entries: readonly SecretSummary[]): TotpImportItem[] {
  const taken = entries.map((entry) => ({ id: entry.id, label: entry.label }));
  return rows
    .filter((row) => row.include)
    .map((row) => {
      const base = (row.params.issuer || row.params.account || '2FA code').trim();
      if (row.targetId) return { params: row.params, targetId: row.targetId, label: base };
      const label = uniqueImportLabel(base, row.params.issuer ? row.params.account : undefined, taken);
      taken.push({ id: `new-${row.key}`, label });
      return { params: row.params, targetId: null, label };
    });
}
