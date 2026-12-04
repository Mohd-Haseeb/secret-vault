/**
 * Offline check against a bundled list of the 100,000 most common leaked
 * passwords (SecLists, MIT licence; see scripts/generate-common-passwords.js).
 * This is NOT a live breach check: nothing is sent anywhere, and a password
 * missing from the list may still have leaked.
 *
 * Matching: the candidate is lowercased and compared with the lowercased list
 * (so "Password1" matches "password1"). Whitespace is not trimmed. The list is
 * a Golomb-coded set of 53-bit hashes (false positives about 1 in a million,
 * no false negatives), with a block index so a lookup decodes one block of 64 values.
 */

type Gcs = {
  count: number;
  modulus: number;
  p: number;
  block: number;
  blockBits: number[];
  blockBases: number[];
  base64: string;
};

// Must match scripts/generate-common-passwords.js.
export function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Base64 char code -> 6-bit value; built once, tiny. */
let sextets: Uint8Array | null = null;

function sextetTable(): Uint8Array {
  if (sextets) return sextets;
  const table = new Uint8Array(128);
  for (let i = 0; i < B64.length; i += 1) table[B64.charCodeAt(i)] = i;
  sextets = table;
  return table;
}

let data: Gcs | null = null;

function load(): Gcs {
  if (data) return data;
  // Lazy: the ~350 KB data module is only evaluated on the first lookup.
  data = (require('./data/commonPasswords') as { COMMON_PASSWORDS_GCS: Gcs }).COMMON_PASSWORDS_GCS;
  return data;
}

/**
 * Membership test without decoding the whole set: binary-search the block checkpoints for the
 * last block whose base value is below the target, then Rice-decode just that block straight
 * from the base64 text (bits are MSB-first, so bit i lives in sextet i / 6).
 */
function contains(gcs: Gcs, target: number): boolean {
  const { blockBases, blockBits, block, base64, p, count } = gcs;
  let lo = 0;
  let hi = blockBases.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (blockBases[mid] < target) lo = mid;
    else hi = mid - 1;
  }
  const table = sextetTable();
  const unit = 2 ** p;
  let bit = blockBits[lo];
  let prev = blockBases[lo];
  const end = Math.min(count, (lo + 1) * block);
  for (let i = lo * block; i < end; i += 1) {
    let q = 0;
    while ((table[base64.charCodeAt((bit / 6) | 0)] >> (5 - (bit % 6))) & 1) {
      q += 1;
      bit += 1;
    }
    bit += 1; // the terminating 0
    let r = 0;
    for (let k = 0; k < p; k += 1) {
      r = r * 2 + ((table[base64.charCodeAt((bit / 6) | 0)] >> (5 - (bit % 6))) & 1);
      bit += 1;
    }
    prev += q * unit + r;
    if (prev === target) return true;
    if (prev > target) return false;
  }
  return false;
}

let lastQuery: string | null = null;
let lastResult = false;

/** True when the password (case-insensitively) is in the bundled common-password list. */
export function isCommonPassword(password: string): boolean {
  if (!password || password.length > 64) return false;
  // The strength meter and health both ask twice for the same value.
  if (password === lastQuery) return lastResult;
  const gcs = load();
  lastResult = contains(gcs, cyrb53(password.toLowerCase()) % (gcs.modulus * 2 ** gcs.p));
  lastQuery = password;
  return lastResult;
}
