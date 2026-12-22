import { useCallback, useState } from 'react';
import {
  consumeAutofillUsageEvents,
  consumeVerifiedAppEvents,
  getBrowserAutofillModes,
  isAutofillServiceSelected,
  isAutofillSupported,
  removeAutofillCredential,
  upsertAutofillCredential,
} from '../../../modules/vault-autofill';
import {
  loadProtectedSecretValue,
  loadTotpUri,
  MetadataPatch,
  patchSecretMetadata,
} from '../../storage/vaultStorage';
import type { AutofillStatus, SecretSummary } from '../../types';
import { verifiedAppPatches } from '../appCerts';
import { passkeyNativeId } from '../passkeys';
import { mirrorCard, unmirrorCard } from './cardMirror';
import { mirrorsToAutofill, warn } from './helpers';
import type { VaultCore } from './types';

/**
 * Keeps the native autofill copy in step with the vault: per-entry mirroring, the
 * autofill status, and the usage / verified-app events the native side queues.
 */
export function useAutofillSync({
  entriesRef,
  settingsRef,
  loadErrorRef,
  applyPatchesToState,
  markBackupDirty,
}: Pick<
  VaultCore,
  'entriesRef' | 'settingsRef' | 'loadErrorRef' | 'applyPatchesToState' | 'markBackupDirty'
>) {
  const [autofill, setAutofill] = useState<AutofillStatus>({
    supported: false,
    serviceSelected: false,
    browsers: [],
  });


  const refreshAutofillStatus = useCallback(async () => {
    const supported = isAutofillSupported();
    const serviceSelected = supported
      ? await isAutofillServiceSelected()
      : false;
    const browsers = supported ? (await getBrowserAutofillModes()) ?? [] : [];
    setAutofill((current) =>
      current.supported === supported &&
      current.serviceSelected === serviceSelected &&
      JSON.stringify(current.browsers) === JSON.stringify(browsers)
        ? current
        : { supported, serviceSelected, browsers },
    );
  }, []);


  // "Remember this app?" accepted in the native autofill dialog: bind the app's signing
  // certificate into the entry's metadata (one batched write).
  const applyVerifiedAppEvents = useCallback(async () => {
    try {
      const events = (await consumeVerifiedAppEvents()) ?? [];
      const patches = verifiedAppPatches(entriesRef.current, events);
      if (patches.length === 0) {
        return;
      }
      await patchSecretMetadata(patches);
      applyPatchesToState(patches);
      markBackupDirty();
    } catch (error) {
      warn('Failed to record verified apps', error);
    }
  }, [applyPatchesToState, markBackupDirty]);

  const applyUsageEvents = useCallback(async () => {
    await applyVerifiedAppEvents();
    const events = (await consumeAutofillUsageEvents()) ?? [];
    if (events.length === 0) {
      return;
    }
    const latest = new Map<string, number>();
    for (const event of events) {
      latest.set(event.id, Math.max(latest.get(event.id) ?? 0, event.at));
    }
    // One lookup table instead of a scan of the vault per event. Passkey events
    // carry the native passkey id, not the vault entry id.
    const byId = new Map<string, SecretSummary>();
    for (const item of entriesRef.current) {
      byId.set(item.id, item);
      if (item.kind === 'passkey') {
        const nativeId = passkeyNativeId(item);
        if (!byId.has(nativeId)) byId.set(nativeId, item);
      }
    }
    const patches: MetadataPatch[] = [];
    for (const [id, at] of latest) {
      const entry = byId.get(id);
      const iso = new Date(at).toISOString();
      if (!entry || (entry.lastAutofilledAt && entry.lastAutofilledAt >= iso)) {
        continue;
      }
      patches.push({ id: entry.id, patch: { lastAutofilledAt: iso } });
    }
    if (patches.length === 0) {
      return;
    }
    // One index write and one list update for every fill since the last visit.
    try {
      await patchSecretMetadata(patches);
      applyPatchesToState(patches);
    } catch (error) {
      warn('Failed to record autofill usage', error);
    }
  }, [applyPatchesToState, applyVerifiedAppEvents]);


  const syncAutofillEntry = useCallback(
    async (summary: SecretSummary, secret: string, totp?: string | null) => {
      if (!settingsRef.current.autofillEnabled || summary.kind === 'passkey') {
        return;
      }
      try {
        if (mirrorsToAutofill(summary)) {
          await upsertAutofillCredential({
            id: summary.id,
            label: summary.label,
            username: summary.username ?? '',
            password: secret,
            websites: summary.websites ?? [],
            ...(summary.appCerts ? { appCerts: summary.appCerts } : {}),
            ...(totp ? { totp } : {}),
          });
        } else {
          await removeAutofillCredential(summary.id);
        }
        // Cards have their own store and switch; the security code is read from the vault there.
        await mirrorCard({ entriesRef, settingsRef, loadErrorRef }, summary, secret);
      } catch (error) {
        console.warn('Failed to sync autofill credential', error);
      }
    },
    [],
  );

  const removeAutofillEntry = useCallback(async (id: string) => {
    if (!settingsRef.current.autofillEnabled) {
      return;
    }
    try {
      await removeAutofillCredential(id);
      await unmirrorCard({ entriesRef, settingsRef, loadErrorRef }, id);
    } catch (error) {
      console.warn('Failed to remove autofill credential', error);
    }
  }, []);

  /**
   * Brings the native autofill copy of credential `id` back in line with the vault:
   * re-mirrors the vault's login, or removes the native one when the vault has none.
   * Used when a one-tap save's native write isn't what ended up in the vault.
   */
  const reconcileNativeCredential = useCallback(
    async (id: string) => {
      if (!settingsRef.current.autofillEnabled || loadErrorRef.current !== null) {
        return;
      }
      const entry = entriesRef.current.find((item) => item.id === id);
      if (!entry) {
        await removeAutofillEntry(id);
        return;
      }
      try {
        const [secret, totp] = await Promise.all([
          loadProtectedSecretValue(id, { strict: true }),
          entry.hasTotp ? loadTotpUri(id, { strict: true }) : Promise.resolve(null),
        ]);
        await syncAutofillEntry(entry, secret ?? '', totp);
      } catch (error) {
        warn('Failed to restore an autofill credential', error);
      }
    },
    [removeAutofillEntry, syncAutofillEntry],
  );


  return {
    autofill,
    refreshAutofillStatus,
    applyUsageEvents,
    syncAutofillEntry,
    removeAutofillEntry,
    reconcileNativeCredential,
  };
}
