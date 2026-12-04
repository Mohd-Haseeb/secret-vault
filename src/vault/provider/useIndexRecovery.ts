import { useCallback } from 'react';
import {
  type NativePasskey,
  upsertAutofillCredentials,
  upsertNativePasskeys,
} from '../../../modules/vault-autofill';
import {
  IndexRecoveryOption,
  loadProtectedSecretValue,
  loadTotpUri,
  recoverOrphanedSecrets as recoverStoredOrphans,
  recoverVaultIndex as recoverStoredIndex,
  scanOrphanedSecrets as scanStoredOrphans,
} from '../../storage/vaultStorage';
import type { SecretSummary } from '../../types';
import { entryToNativePasskey } from '../passkeys';
import { mirrorsToAutofill, warn } from './helpers';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';
import type { usePasskeySync } from './usePasskeySync';

/** Retrying, repairing, and recovering orphaned entries from an unreadable/damaged vault index. */
export function useIndexRecovery(
  {
    loadErrorRef,
    settingsRef,
    setStatusMessage,
    markBackupDirty,
    ensureStrongAccess,
    ensureIndexLoaded,
  }: Pick<
    VaultCore,
    | 'loadErrorRef'
    | 'settingsRef'
    | 'setStatusMessage'
    | 'markBackupDirty'
    | 'ensureStrongAccess'
    | 'ensureIndexLoaded'
  >,
  {
    readIndex,
    applyIndexLoad,
  }: {
    readIndex: () => Promise<{
      entries: SecretSummary[];
      trashed?: SecretSummary[];
      skipped: number;
    } | null>;
    applyIndexLoad: (
      result: {
        entries: SecretSummary[];
        trashed?: SecretSummary[];
        skipped: number;
      } | null,
    ) => void;
  },
  { applyUsageEvents }: Pick<ReturnType<typeof useAutofillSync>, 'applyUsageEvents'>,
  { syncNativePasskeys }: Pick<ReturnType<typeof usePasskeySync>, 'syncNativePasskeys'>,
) {

  const retryLoad = useCallback(async () => {
    const result = await readIndex();
    applyIndexLoad(result);
    if (!result) {
      setStatusMessage({
        tone: 'error',
        text: "Still couldn’t read your vault. Try again in a moment, or restart the app.",
      });
      return;
    }
    setStatusMessage(null);
    if (settingsRef.current.autofillEnabled) {
      void (async () => {
        await syncNativePasskeys();
        await applyUsageEvents();
      })();
    }
  }, [applyIndexLoad, applyUsageEvents, readIndex, settingsRef, setStatusMessage, syncNativePasskeys]);

  const recoverVaultIndex = useCallback(
    async (option: IndexRecoveryOption) => {
      if (loadErrorRef.current === null) {
        return false;
      }
      if (!(await ensureStrongAccess('Confirm it is you to repair your vault'))) {
        return false;
      }
      try {
        await recoverStoredIndex(option);
      } catch (error) {
        warn('Index recovery failed', error);
        setStatusMessage({
          tone: 'error',
          text: "Couldn’t repair your vault. Nothing was changed.",
        });
        return false;
      }
      const result = await readIndex();
      applyIndexLoad(result);
      if (!result) {
        return false;
      }
      setStatusMessage(null);
      return true;
    },
    [applyIndexLoad, ensureStrongAccess, loadErrorRef, readIndex, setStatusMessage],
  );

  const scanOrphanedSecrets = useCallback(async (): Promise<number> => {
    if (loadErrorRef.current !== null) {
      return 0;
    }
    try {
      return await scanStoredOrphans();
    } catch (error) {
      warn('Failed to scan orphaned secrets', error);
      return 0;
    }
  }, [loadErrorRef]);

  const recoverOrphanedSecrets = useCallback(async (): Promise<number> => {
    if (!ensureIndexLoaded()) {
      return 0;
    }
    if (!(await ensureStrongAccess('Authenticate to recover orphaned secrets'))) {
      return 0;
    }
    try {
      const recovered = await recoverStoredOrphans();
      if (recovered.length === 0) {
        setStatusMessage({
          tone: 'info',
          text: 'No orphaned secrets found to recover.',
        });
        return 0;
      }
      const result = await readIndex();
      applyIndexLoad(result);
      markBackupDirty();
      if (settingsRef.current.autofillEnabled) {
        try {
          const logins: Parameters<typeof upsertAutofillCredentials>[0] = [];
          const passkeys: NativePasskey[] = [];
          for (const entry of recovered) {
            const secret = await loadProtectedSecretValue(entry.id).catch(() => null);
            if (entry.kind === 'passkey') {
              if (secret) {
                const native = entryToNativePasskey(entry, secret);
                if (native) passkeys.push(native);
              }
            } else if (mirrorsToAutofill(entry) && secret !== null) {
              const totp = entry.hasTotp
                ? await loadTotpUri(entry.id).catch(() => null)
                : null;
              logins.push({
                id: entry.id,
                label: entry.label,
                username: entry.username ?? '',
                password: secret,
                websites: entry.websites ?? [],
                ...(entry.appCerts ? { appCerts: entry.appCerts } : {}),
                ...(totp ? { totp } : {}),
              });
            }
          }
          if (logins.length > 0) await upsertAutofillCredentials(logins);
          if (passkeys.length > 0) await upsertNativePasskeys(passkeys);
        } catch (error) {
          warn('Failed to sync recovered secrets to autofill', error);
        }
      }
      setStatusMessage({
        tone: 'success',
        text: `Recovered ${recovered.length} ${recovered.length === 1 ? 'secret' : 'secrets'}.`,
      });
      return recovered.length;
    } catch (error) {
      warn('Failed to recover orphaned secrets', error);
      setStatusMessage({
        tone: 'error',
        text: 'Could not recover orphaned secrets. Please try again.',
      });
      return 0;
    }
  }, [
    applyIndexLoad,
    ensureIndexLoaded,
    ensureStrongAccess,
    markBackupDirty,
    readIndex,
    setStatusMessage,
    settingsRef,
  ]);

  return {
    retryLoad,
    recoverVaultIndex,
    scanOrphanedSecrets,
    recoverOrphanedSecrets,
  };
}
