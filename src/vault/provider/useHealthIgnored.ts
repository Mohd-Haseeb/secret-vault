import { useCallback } from 'react';
import { patchSecretMetadata } from '../../storage/vaultStorage';
import type { HealthIssue } from '../../types';
import { warn } from './helpers';
import type { VaultCore } from './types';

/** Dismissed password-health warnings, kept on the entry (metadata only). */
export function useHealthIgnored({
  entriesRef,
  applyPatchesToState,
  markBackupDirty,
  setStatusMessage,
}: Pick<
  VaultCore,
  'entriesRef' | 'applyPatchesToState' | 'markBackupDirty' | 'setStatusMessage'
>) {
  const setHealthIgnored = useCallback(
    async (id: string, issues: HealthIssue[]) => {
      if (!entriesRef.current.some((entry) => entry.id === id)) return false;
      const patches = [
        { id, patch: { healthIgnored: issues.length > 0 ? [...new Set(issues)] : undefined } },
      ];
      try {
        await patchSecretMetadata(patches);
        applyPatchesToState(patches);
        markBackupDirty();
        return true;
      } catch (error) {
        warn('Failed to dismiss a health warning', error);
        setStatusMessage({ tone: 'error', text: 'Couldn’t save that. Please try again.' });
        return false;
      }
    },
    [applyPatchesToState, entriesRef, markBackupDirty, setStatusMessage],
  );
  return { setHealthIgnored };
}
