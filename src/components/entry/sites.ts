/**
 * Websites and apps are stored the same way ("github.com",
 * "com.instagram.android"). Android package names are reverse-DNS, so they
 * start with a TLD-like segment; web domains end with one.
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
  if (parts.length < 2 || !REVERSE_DNS_PREFIXES.has(parts[0])) return false;
  // "me.com", "in.gov": two segments ending in a TLD are domains.
  if (parts.length === 2 && COMMON_TLDS.has(parts[1])) return false;
  return true;
}
