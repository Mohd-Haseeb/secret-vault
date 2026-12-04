/**
 * Labels for logins captured by autofill. Pure; no secrets involved.
 */

export type CaptureLabelInput = {
  displayName?: string | null;
  webDomain?: string | null;
  packageName?: string | null;
};

/** Subdomains that say nothing about the service ("accounts.google.com" -> Google). */
const NOISE_PREFIXES = new Set([
  'www',
  'm',
  'mobile',
  'login',
  'accounts',
  'account',
  'auth',
  'signin',
  'sso',
  'secure',
  'app',
]);

/** Second-level labels that make a two-part public suffix (co.uk, com.au, ...). */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'ne', 'or']);

/** Country codes that use those second levels. Small on purpose, not the full public suffix list. */
const MULTI_PART_TLDS = new Set([
  'uk', 'au', 'nz', 'in', 'jp', 'br', 'za', 'kr', 'sg', 'hk', 'tw', 'mx', 'ar', 'tr', 'id', 'my', 'th', 'il', 'ng', 'pk', 'ph', 'vn',
]);

/** A few brands whose casing plain capitalisation gets wrong. */
const BRAND_CASING: Record<string, string> = {
  github: 'GitHub',
  gitlab: 'GitLab',
  linkedin: 'LinkedIn',
  paypal: 'PayPal',
  youtube: 'YouTube',
  stackoverflow: 'Stack Overflow',
  whatsapp: 'WhatsApp',
  icloud: 'iCloud',
  ebay: 'eBay',
  openai: 'OpenAI',
};

function capitalise(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : '';
}

function titleCase(name: string): string {
  const brand = BRAND_CASING[name.toLowerCase()];
  if (brand) return brand;
  return name
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(capitalise)
    .join(' ');
}

/** "accounts.google.com" -> "google"; "amazon.co.uk" -> "amazon". Null for IPs and bare hosts. */
export function registrableName(host: string): string | null {
  const cleaned = host
    .trim()
    .toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
    .split(/[/?#:]/)[0]
    .replace(/\.$/, '');
  if (!cleaned || /^[\d.]+$/.test(cleaned)) return null;
  let parts = cleaned.split('.').filter(Boolean);
  if (parts.length < 2) return null;
  const tld = parts[parts.length - 1];
  const second = parts[parts.length - 2];
  const suffixLength =
    parts.length >= 3 && MULTI_PART_TLDS.has(tld) && SECOND_LEVEL.has(second) ? 2 : 1;
  const base = parts.slice(0, parts.length - suffixLength);
  // Drop noise prefixes only while something else remains ("login.live.com" -> live).
  parts = base;
  while (parts.length > 1 && NOISE_PREFIXES.has(parts[0])) parts = parts.slice(1);
  // Keep the registrable part: the last remaining label.
  return parts[parts.length - 1] || null;
}

/**
 * The label for a login saved from the autofill prompt. A web domain gives the
 * site name ("github.com" -> "GitHub"); an app keeps its own label; otherwise
 * the display name, capitalised.
 */
export function labelForCapture({ displayName, webDomain, packageName }: CaptureLabelInput): string {
  const name = (displayName ?? '').trim();
  const domain = (webDomain ?? '').trim();
  // An app request: its display name is the app's label already.
  if (!domain && packageName && name && name !== packageName) return capitalise(name);
  const site = registrableName(domain || (name.includes('.') && !name.includes(' ') ? name : ''));
  if (site) return titleCase(site);
  return capitalise(name);
}

const compareLabel = (label: string) => label.trim().toLocaleLowerCase();

/**
 * A capture label no existing entry uses (the editor refuses duplicates, so a login saved
 * with a taken label could never be edited): "GitHub", else "GitHub (username)", else
 * "GitHub 2", "GitHub 3", ...  Compared like the editor does (trimmed, case-insensitive).
 * `ignoreId` skips the entry being updated.
 */
export function uniqueCaptureLabel(
  input: CaptureLabelInput & { username?: string | null },
  entries: readonly { id: string; label: string }[],
  ignoreId?: string,
): string {
  const taken = new Set(
    entries.filter((entry) => entry.id !== ignoreId).map((entry) => compareLabel(entry.label)),
  );
  const base = labelForCapture(input) || 'Login';
  if (!taken.has(compareLabel(base))) return base;
  const username = (input.username ?? '').trim();
  if (username) {
    const withUser = `${base} (${username})`;
    if (!taken.has(compareLabel(withUser))) return withUser;
  }
  let n = 2;
  while (taken.has(compareLabel(`${base} ${n}`))) n += 1;
  return `${base} ${n}`;
}
