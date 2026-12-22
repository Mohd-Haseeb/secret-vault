/**
 * Site matching. Port of the app's web-domain rule (CredentialMatcher.kt and
 * src/components/entry/sites.ts): exact domain or a subdomain of it, and a stored Android
 * package name never matches a web page. This is the anti-phishing boundary: keep the lists
 * and rules identical to the app's.
 */

const REVERSE_DNS_PREFIXES = new Set([
  'com', 'org', 'net', 'io', 'me', 'co', 'de', 'uk', 'fr', 'in', 'edu', 'gov', 'info', 'us',
  'ca', 'au', 'jp', 'ch', 'nl', 'se', 'ru', 'br', 'it', 'es', 'kr', 'cn', 'tw', 'nz', 'be',
  'at', 'dk', 'no', 'fi', 'pl', 'cz', 'il', 'za', 'mx', 'ar', 'tv', 'ai',
]);

const COMMON_TLDS = new Set([
  'com', 'org', 'net', 'io', 'me', 'co', 'dev', 'app', 'ai', 'gov', 'edu', 'info', 'uk', 'de',
  'in', 'us', 'ca', 'au', 'fr', 'jp',
]);

/** True when `site` looks like an Android package name (com.whatsapp, com.x.y) rather than a domain. */
export function isAppPackage(site: string): boolean {
  const parts = site.toLowerCase().split('.');
  if (parts.length < 2 || !REVERSE_DNS_PREFIXES.has(parts[0] ?? '')) return false;
  // "me.com", "in.gov": two segments ending in a TLD are domains.
  if (parts.length === 2 && COMMON_TLDS.has(parts[1] ?? '')) return false;
  return true;
}

/** A stored value is an app when the entry holds certs for it, or when it looks like a package. */
export function isAppValue(raw: string, appCertKeys: readonly string[] = []): boolean {
  const v = raw.trim().toLowerCase();
  if (!v) return false;
  return appCertKeys.includes(v) || isAppPackage(v);
}

export function normalizeHost(raw: string): string {
  let h = raw.trim().toLowerCase();
  if (h.startsWith('[')) {
    // [::1]:8080 -> [::1]
    const end = h.indexOf(']');
    if (end > 0) h = h.slice(0, end + 1);
  } else if ((h.match(/:/g) ?? []).length === 1) {
    // host:port -> host (a bare IPv6 literal has several colons and is left alone)
    h = h.slice(0, h.indexOf(':'));
  }
  if (h.startsWith('www.')) h = h.slice(4);
  return h.replace(/\.+$/, '');
}

/** True when the entry's `websites` hold a domain that is `host` or a parent of it. */
export function matchesWebHost(
  websites: readonly string[],
  host: string,
  appCertKeys: readonly string[] = [],
): boolean {
  const h = normalizeHost(host);
  if (!h) return false;
  return websites.some((raw) => {
    if (isAppValue(raw, appCertKeys)) return false;
    const w = normalizeHost(raw);
    return w.includes('.') && (h === w || h.endsWith(`.${w}`));
  });
}

export type PageInfo = { host: string; origin: string; secure: boolean };

/** The fillable page behind a tab URL: http(s) only. */
export function pageInfo(url: string | undefined): PageInfo | null {
  if (!url) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (!parsed.hostname) return null;
  const local =
    parsed.hostname === 'localhost' ||
    parsed.hostname === '127.0.0.1' ||
    parsed.hostname === '[::1]';
  return {
    host: parsed.hostname,
    origin: parsed.origin,
    secure: parsed.protocol === 'https:' || local,
  };
}

/** Web domains of an entry, for display ("github.com"), app ids left out. */
export function webDomains(websites: readonly string[], appCertKeys: readonly string[] = []): string[] {
  return websites.filter((w) => !isAppValue(w, appCertKeys));
}
