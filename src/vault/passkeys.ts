import type { NativePasskey } from '../../modules/vault-autofill';
import type { EntryField, SecretSummary } from '../types';
import { normalizeLabelForComparison, type PersistedSecretEntry } from './vaultHelpers';

/**
 * Passkey entries (kind 'passkey', created by Android's Credential Manager provider).
 *
 * - the PKCS#8 private key is the entry's secret value (`secret.<id>` in secure storage)
 * - everything else is public data and lives in metadata `fields`
 * - the private key is never revealed, copied, shown, kept in history or health-checked
 */

const PASSKEY_FIELD_LABELS: Record<string, string> = {
  passkeyId: 'Native ID',
  rpId: 'Website or app',
  rpName: 'Service name',
  userName: 'User name',
  userDisplayName: 'Display name',
  userHandle: 'User handle',
  credentialId: 'Credential ID',
  appPackage: 'App',
  appCertSha256: 'App signing certificate',
  origin: 'Browser origin',
};

function passkeyField(
  entry: Pick<SecretSummary, 'fields'>,
  key: string,
): string | undefined {
  const value = entry.fields?.find((field) => field.key === key)?.value;
  return value ? value : undefined;
}

/** Native id this entry mirrors (what usage events and removals are keyed by). */
export function passkeyNativeId(entry: Pick<SecretSummary, 'id' | 'fields'>): string {
  return passkeyField(entry, 'passkeyId') ?? entry.id;
}

/** WebAuthn credential id (non-secret), used to recognise a passkey across native ids. */
export function passkeyCredentialId(entry: Pick<SecretSummary, 'fields'>): string | undefined {
  return passkeyField(entry, 'credentialId');
}

function iso(ms: number | undefined): string | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function uniqueLabel(base: string, taken: Set<string>): string {
  let label = base;
  let n = 2;
  while (taken.has(normalizeLabelForComparison(label))) {
    label = `${base} ${n}`;
    n += 1;
  }
  taken.add(normalizeLabelForComparison(label));
  return label;
}

/** Builds the persisted vault entry for a natively created passkey. */
export function passkeyToEntry(
  passkey: NativePasskey,
  takenLabels: Set<string>,
): PersistedSecretEntry {
  const values: [string, string | undefined][] = [
    ['passkeyId', passkey.id],
    ['rpId', passkey.rpId],
    ['rpName', passkey.rpName],
    ['userName', passkey.userName],
    ['userDisplayName', passkey.userDisplayName],
    ['userHandle', passkey.userHandle],
    ['credentialId', passkey.credentialId],
    ['appPackage', passkey.appPackage],
    ['appCertSha256', passkey.appCertSha256],
    ['origin', passkey.origin],
  ];
  const fields: EntryField[] = values
    .filter(([, value]) => !!value)
    .map(([key, value]) => ({
      key,
      label: PASSKEY_FIELD_LABELS[key] ?? key,
      value: value as string,
    }));
  const createdAt = iso(passkey.createdAt) ?? new Date().toISOString();
  const lastUsed = iso(passkey.lastUsedAt);
  const site = passkey.rpName || passkey.rpId;
  return {
    id: `passkey_${passkey.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    label: uniqueLabel(`${site} passkey`, takenLabels),
    secret: passkey.privateKey,
    tags: [],
    pinned: false,
    createdAt,
    updatedAt: createdAt,
    username: passkey.userName || undefined,
    kind: 'passkey',
    fields,
    ...(lastUsed ? { lastAutofilledAt: lastUsed } : {}),
  };
}

/** Maps a vault passkey entry (with its private key) back to the native shape; null if incomplete. */
export function entryToNativePasskey(
  entry: SecretSummary,
  privateKey: string,
): NativePasskey | null {
  const rpId = passkeyField(entry, 'rpId');
  const credentialId = passkeyField(entry, 'credentialId');
  const userHandle = passkeyField(entry, 'userHandle');
  if (!privateKey || !rpId || !credentialId || userHandle === undefined) return null;
  const createdMs = Date.parse(entry.createdAt);
  const usedMs = entry.lastAutofilledAt ? Date.parse(entry.lastAutofilledAt) : NaN;
  return {
    id: passkeyNativeId(entry),
    rpId,
    rpName: passkeyField(entry, 'rpName'),
    userName: passkeyField(entry, 'userName') ?? entry.username ?? '',
    userDisplayName: passkeyField(entry, 'userDisplayName'),
    userHandle,
    credentialId,
    privateKey,
    createdAt: Number.isFinite(createdMs) ? createdMs : Date.now(),
    lastUsedAt: Number.isFinite(usedMs) ? usedMs : undefined,
    appPackage: passkeyField(entry, 'appPackage'),
    appCertSha256: passkeyField(entry, 'appCertSha256'),
    origin: passkeyField(entry, 'origin'),
  };
}

/**
 * Which natively created passkeys still need a vault entry: skips ones whose native id or
 * credential id is already stored (or repeated in the batch). Skipped ones are still
 * returned in `allIds` so they can be marked synced.
 */
export function planPasskeySync(
  existing: SecretSummary[],
  incoming: NativePasskey[],
): { toCreate: NativePasskey[]; allIds: string[] } {
  const nativeIds = new Set<string>();
  const credentialIds = new Set<string>();
  for (const entry of existing) {
    if (entry.kind !== 'passkey') continue;
    nativeIds.add(passkeyNativeId(entry));
    const credentialId = passkeyField(entry, 'credentialId');
    if (credentialId) credentialIds.add(credentialId);
  }
  const toCreate: NativePasskey[] = [];
  for (const passkey of incoming) {
    if (nativeIds.has(passkey.id) || credentialIds.has(passkey.credentialId)) continue;
    nativeIds.add(passkey.id);
    credentialIds.add(passkey.credentialId);
    toCreate.push(passkey);
  }
  return { toCreate, allIds: incoming.map((p) => p.id) };
}
