import { TotpParams } from '../types';
import { normalizeWebsites } from '../vault/vaultHelpers';
import { parseTotp, serializeTotp } from '../vault/totp';

/**
 * Normalizes URL text from an export into bare hosts / Android package names,
 * the same way the editor does. `android://<hash>@com.example.app/` becomes
 * `com.example.app` (the hash is base64 and may contain slashes, so it is
 * handled before the generic host parser).
 */
export function websitesFromUrls(raw: string): string[] {
  const out: string[] = [];
  for (const token of raw.split(/[\s,]+/)) {
    if (!token) continue;
    const android = /^android:\/\/.*@([^/?#\s]+)/i.exec(token);
    for (const host of normalizeWebsites(android ? android[1] : token)) {
      if (!out.includes(host)) out.push(host);
    }
  }
  return out;
}

/**
 * Accepts an otpauth:// URI or a bare base32 secret and returns a normalized
 * otpauth URI, or null when it isn't a valid TOTP (hotp, steam://, garbage).
 */
export function normalizeTotpInput(raw: string, issuer?: string, account?: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  const params: TotpParams | null = parseTotp(text);
  if (!params) return null;
  const withLabel: TotpParams = { ...params };
  if (!/^otpauth:\/\//i.test(text)) {
    if (issuer?.trim()) withLabel.issuer = issuer.trim();
    if (account?.trim()) withLabel.account = account.trim();
  }
  return serializeTotp(withLabel);
}
