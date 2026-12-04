/**
 * Scrubbing for the local diagnostic log (see src/diagnostics/log.ts). Error text can
 * quote user data ("No entry named “My Bank”", a URL, an email), so anything that could
 * be an entry name, website, username, code or key is replaced before it is stored.
 * Stacks keep only function names and bundle positions.
 */

export const MAX_MESSAGE_LENGTH = 300;
export const MAX_STACK_FRAMES = 15;

const REPLACEMENTS: [RegExp, string][] = [
  // Quoted text (entry labels, field values): straight double, curly double, curly single.
  [/"[^"\n]*"/g, '"…"'],
  [/“[^”\n]*”/g, '“…”'],
  [/‘[^’\n]*’/g, '‘…’'],
  // otpauth://, https://, content:// (SAF folders), file:// ...
  [/\b[a-z][a-z0-9+.-]*:\/\/\S*/gi, '[url]'],
  [/[^\s@]+@[^\s@]+\.[^\s@]+/g, '[email]'],
  // Bare domains (example.com, accounts.google.co.uk).
  [/\b(?:[a-z0-9-]+\.)+[a-z]{2,}\b/gi, '[domain]'],
  // Long tokens: keys, base64, hex ids.
  [/[A-Za-z0-9+/_=-]{24,}/g, '[redacted]'],
  // Card numbers, codes, phone numbers: 6+ digits, optionally spaced or dashed.
  [/\d(?:[ -]?\d){5,}/g, '[number]'],
];

/** One-line, length-capped error text with user data removed. */
export function scrubText(text: string, max = MAX_MESSAGE_LENGTH): string {
  let out = text.replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of REPLACEMENTS) {
    out = out.replace(pattern, replacement);
  }
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

// "at fn (file:1:2)", "at file:1:2", "fn@file:1:2" (Hermes / JSC / V8 shapes).
const FRAME_PATTERNS = [
  /^\s*at\s+(.*?)\s+\((?:address at\s+)?(.+?):(\d+):(\d+)\)\s*$/,
  /^\s*at\s+(?:address at\s+)?(.+?):(\d+):(\d+)\s*$/,
  /^\s*(.*?)@(.+?):(\d+):(\d+)\s*$/,
];

function basename(file: string): string {
  const clean = file.split(/[?#]/)[0];
  return clean.slice(clean.lastIndexOf('/') + 1) || 'unknown';
}

function safeName(name: string): string {
  // Function names are code identifiers; drop anything else.
  const trimmed = name.trim();
  return /^[\w$.<>[\]\s-]{1,80}$/.test(trimmed) && trimmed ? trimmed : 'anonymous';
}

/** Stack frames as "fn (file:line:col)" with the directory dropped; at most MAX_STACK_FRAMES. */
export function scrubStack(stack: string | undefined): string[] {
  if (!stack) return [];
  const frames: string[] = [];
  for (const line of stack.split('\n')) {
    if (frames.length >= MAX_STACK_FRAMES) break;
    for (const [index, pattern] of FRAME_PATTERNS.entries()) {
      const m = pattern.exec(line);
      if (!m) continue;
      if (index === 1) {
        frames.push(`anonymous (${basename(m[1])}:${m[2]}:${m[3]})`);
      } else {
        frames.push(`${safeName(m[1])} (${basename(m[2])}:${m[3]}:${m[4]})`);
      }
      break;
    }
  }
  return frames;
}

/** Message of anything thrown or logged: Error, string, or something else. */
export function describeValue(value: unknown): string {
  if (value instanceof Error) return value.name ? `${value.name}: ${value.message}` : value.message;
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'object') {
    const message = (value as { message?: unknown }).message;
    if (typeof message === 'string') return message;
    return Object.prototype.toString.call(value);
  }
  return String(value);
}
