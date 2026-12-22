/**
 * One-time recovery codes of a login. Stored as ONE secret field holding newline-separated text,
 * a used code prefixed with "[x] ", so older app versions and the Chrome extension can still
 * read it. Pure: no storage, no React.
 */

export const RECOVERY_CODES_KEY = 'recoveryCodes';
export const RECOVERY_CODES_LABEL = 'Recovery codes';

export type RecoveryCode = { code: string; used: boolean };

const USED_PREFIX = /^\[[xX]\]\s*/;
/** "1. ", "12) ", "- ", "* ", "• ": list decoration from a pasted page, never part of a code. */
const LIST_MARKER = /^(?:\d{1,3}[.)](?=\s|$)|[-*](?=\s|$)|[•‣◦·▪])\s*/;

/** Adds codes to a list, dropping blanks and exact duplicates (a used copy stays used). */
function unique(codes: Iterable<RecoveryCode>): RecoveryCode[] {
  const byCode = new Map<string, RecoveryCode>();
  for (const item of codes) {
    if (!item.code) continue;
    const existing = byCode.get(item.code);
    if (!existing) byCode.set(item.code, { ...item });
    else if (item.used) existing.used = true;
  }
  return [...byCode.values()];
}

function readLine(line: string): RecoveryCode {
  let text = line.trim();
  let used = false;
  const take = (pattern: RegExp) => {
    const match = pattern.exec(text);
    if (match) text = text.slice(match[0].length).trim();
    return !!match;
  };
  // The used mark may sit before or after a list number.
  used = take(USED_PREFIX);
  take(LIST_MARKER);
  used = take(USED_PREFIX) || used;
  return { code: text, used };
}

/** The stored value: one code per line. */
export function parseRecoveryCodes(value: string | undefined): RecoveryCode[] {
  return unique(
    (value ?? '').split(/\r?\n/).map((line) => {
      const trimmed = line.trim();
      const used = USED_PREFIX.test(trimmed);
      return { code: used ? trimmed.replace(USED_PREFIX, '') : trimmed, used };
    }),
  );
}

export function serializeRecoveryCodes(codes: readonly RecoveryCode[]): string {
  return codes.map((item) => `${item.used ? '[x] ' : ''}${item.code}`).join('\n');
}

/**
 * Text typed or pasted by the user: one code per line, or comma/semicolon separated when it is
 * a single line. Codes with inner spaces or dashes stay whole.
 */
export function parsePastedCodes(text: string): RecoveryCode[] {
  let lines = text.split(/\r?\n|\r/).filter((line) => line.trim());
  if (lines.length === 1) lines = lines[0].split(/[,;]/);
  return unique(lines.map(readLine));
}

/** The stored value for edited text, keeping the used mark of every code that is still there. */
export function editRecoveryCodes(text: string, usedCodes: ReadonlySet<string>): string {
  return serializeRecoveryCodes(
    parsePastedCodes(text).map((item) => ({ ...item, used: item.used || usedCodes.has(item.code) })),
  );
}

/** Several logins' codes as one list, in order; used anywhere means used. */
export function mergeRecoveryCodes(values: readonly string[]): string {
  return serializeRecoveryCodes(unique(values.flatMap((value) => parseRecoveryCodes(value))));
}
