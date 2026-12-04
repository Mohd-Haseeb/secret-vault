import { useCallback } from 'react';
import { loadProtectedSecretValue } from '../../storage/vaultStorage';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../../utils/async';
import { computePasswordHealth } from '../health';
import { ENTRY_TEMPLATES, resolveEntryKind } from '../templates';
import { warn } from './helpers';
import type { VaultCore } from './types';

/** Password health check: strict reads after device auth, values dropped when done. */
export function usePasswordHealth({
  entriesRef,
  setStatusMessage,
  ensureStrongAccess,
}: Pick<VaultCore, 'entriesRef' | 'setStatusMessage' | 'ensureStrongAccess'>) {

  const analyzePasswordHealth = useCallback(async () => {
    const didAuthenticate = await ensureStrongAccess(
      'Authenticate to check password health',
    );
    if (!didAuthenticate) {
      return null;
    }
    const values = new Map<string, string>();
    try {
      const passwordEntries = entriesRef.current.filter(
        (entry) => ENTRY_TEMPLATES[resolveEntryKind(entry)].primaryIsPassword,
      );
      let unreadableCount = 0;
      await mapWithConcurrency(passwordEntries, BULK_READ_CONCURRENCY, async (entry) => {
        try {
          // Strict, so "couldn't read" is counted instead of looking like "no password".
          const value = await loadProtectedSecretValue(entry.id, { strict: true });
          if (value) {
            values.set(entry.id, value);
          }
        } catch (error) {
          unreadableCount += 1;
          warn('Failed to read an entry for the health check', error);
        }
      });
      setStatusMessage(
        unreadableCount > 0
          ? {
              tone: 'info',
              text: `${unreadableCount} ${unreadableCount === 1 ? 'entry' : 'entries'} couldn’t be read and ${unreadableCount === 1 ? 'was' : 'were'} left out of the check.`,
            }
          : null,
      );
      return { ...computePasswordHealth(entriesRef.current, values), unreadableCount };
    } catch (error) {
      warn('Failed to analyze password health', error);
      setStatusMessage({
        tone: 'error',
        text: 'Could not check password health. Please try again.',
      });
      return null;
    } finally {
      values.clear();
    }
  }, [ensureStrongAccess]);


  return { analyzePasswordHealth };
}
