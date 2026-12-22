/**
 * Page side of "unlock with fingerprint, face, PIN or security key": WebAuthn with the PRF
 * extension. The relying party is the extension itself (its origin), so the credential works
 * nowhere else. The PRF output goes straight to the worker, which uses it to unwrap the vault
 * key (src/background/device.ts).
 *
 * Not in Firefox: it doesn't accept an extension's own origin as a relying party, and claiming
 * a web domain instead would need access to that site.
 */
import { base64ToBytes, bytesToBase64 } from './base64';
import { browserName, isFirefox } from './browser';
import type { DeviceUnlockInfo } from './messages';

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: BufferSource } } };

export function deviceUnlockSupported(): boolean {
  return !isFirefox() && typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;
}

function toBytes(source: BufferSource): Uint8Array<ArrayBuffer> {
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  return new Uint8Array(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength) as ArrayBuffer);
}

async function evaluate(credentialId: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const credential = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: credentialId }],
      userVerification: 'required',
      timeout: 120_000,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  const first = (credential?.getClientExtensionResults() as PrfResults | undefined)?.prf?.results?.first;
  if (!first) throw new Error("This computer's security check can't be used to unlock Secret Vault.");
  return toBytes(first);
}

/** Creates the credential and returns what the worker needs to wrap the vault key. */
export async function createDeviceUnlock(): Promise<{ credentialId: string; prfSalt: string; prf: string }> {
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const credential = (await navigator.credentials.create({
    publicKey: {
      rp: { name: 'Secret Vault for Chrome' },
      user: {
        id: crypto.getRandomValues(new Uint8Array(16)),
        name: 'Secret Vault',
        displayName: 'Secret Vault (this browser)',
      },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -257 },
      ],
      authenticatorSelection: { userVerification: 'required', residentKey: 'discouraged' },
      timeout: 120_000,
      attestation: 'none',
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('Setup was cancelled.');
  const id = new Uint8Array(credential.rawId);
  const results = credential.getClientExtensionResults() as PrfResults;
  if (results.prf?.enabled === false) {
    throw new Error("This computer's security check doesn't support unlocking apps like Secret Vault (no PRF). A security key may work.");
  }
  // Some authenticators return the PRF output at creation; others only when used.
  const prf = results.prf?.results?.first ? toBytes(results.prf.results.first) : await evaluate(id, salt);
  try {
    return { credentialId: bytesToBase64(id), prfSalt: bytesToBase64(salt), prf: bytesToBase64(prf) };
  } finally {
    prf.fill(0);
  }
}

/** Asks for the fingerprint / face / PIN and returns the PRF output for the worker. */
export async function readDeviceUnlock(info: DeviceUnlockInfo): Promise<string> {
  const prf = await evaluate(base64ToBytes(info.credentialId), base64ToBytes(info.prfSalt));
  try {
    return bytesToBase64(prf);
  } finally {
    prf.fill(0);
  }
}

/** Plain-language message for a WebAuthn failure. */
export function describeDeviceError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Cancelled, or the check timed out.';
    if (error.name === 'InvalidStateError') return 'This authenticator is already set up.';
    if (error.name === 'NotSupportedError') return "This computer can't do that check.";
    if (error.name === 'SecurityError') return `${browserName()} refused the request.`;
  }
  return error instanceof Error ? error.message : 'Something went wrong.';
}
