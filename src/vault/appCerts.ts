import { SecretSummary } from '../types';

/**
 * Verified apps: per-entry map of Android package name to the base64url SHA-256 of the
 * signing certificate(s) that app must present before native autofill fills the login.
 * Optional and additive in metadata and backups; everything here is lenient on read
 * (malformed values are dropped, never thrown on) so old or hand-edited data keeps working.
 */
export type AppCerts = Record<string, string[]>;

/** base64url (no padding) SHA-256 = 43 characters. */
const CERT_HASH = /^[A-Za-z0-9_-]{43}$/;

const isCertHash = (value: unknown): value is string =>
  typeof value === 'string' && CERT_HASH.test(value);

/**
 * Strictly validates an untrusted value. Returns undefined when nothing valid remains.
 * With `websites`, also drops packages the entry no longer lists.
 */
export function sanitizeAppCerts(raw: unknown, websites?: readonly string[]): AppCerts | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const allowed = websites ? new Set(websites.map((site) => site.trim().toLowerCase())) : null;
  const out: AppCerts = Object.create(null) as AppCerts;
  for (const [pkg, hashes] of Object.entries(raw as Record<string, unknown>)) {
    const key = pkg.trim().toLowerCase();
    if (!key || (allowed && !allowed.has(key)) || !Array.isArray(hashes)) continue;
    const good = Array.from(new Set(hashes.filter(isCertHash)));
    if (good.length > 0) out[key] = good;
  }
  return Object.keys(out).length > 0 ? { ...out } : undefined;
}

export type VerifiedAppEventInput = { id: string; packageName: string; certs: string[] };

/**
 * Turns native "remember this app" events into metadata patches for entries that still
 * list the package. Pure: the caller applies them with `patchSecretMetadata`.
 */
export function verifiedAppPatches(
  entries: readonly Pick<SecretSummary, 'id' | 'websites' | 'appCerts'>[],
  events: readonly VerifiedAppEventInput[],
): { id: string; patch: { appCerts: AppCerts } }[] {
  const byId = new Map<string, AppCerts>();
  for (const event of events) {
    const entry = entries.find((item) => item.id === event.id);
    if (!entry || !event || typeof event.packageName !== 'string') continue;
    const merged = sanitizeAppCerts(
      { ...(byId.get(entry.id) ?? entry.appCerts ?? {}), [event.packageName]: event.certs },
      entry.websites ?? [],
    );
    if (merged) byId.set(entry.id, merged);
  }
  const patches: { id: string; patch: { appCerts: AppCerts } }[] = [];
  for (const [id, appCerts] of byId) {
    const entry = entries.find((item) => item.id === id);
    if (JSON.stringify(entry?.appCerts ?? null) === JSON.stringify(appCerts)) continue;
    patches.push({ id, patch: { appCerts } });
  }
  return patches;
}
