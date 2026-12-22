import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import {
  clearAutofillCards,
  isCardAutofillSupported,
  replaceAutofillCards,
  type AutofillCard,
} from '../../../modules/vault-autofill';
import type { VaultSettings } from '../../types';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../../utils/async';
import { cardRevision, inCardQueue, isCardEntry, readAutofillCard, reconcileCards } from './cardMirror';
import { warn } from './helpers';
import type { VaultCore } from './types';

/** The "Fill payment cards" switch (Android): copies cards into the native store. */
export function useCardAutofill(
  {
    entriesRef,
    settingsRef,
    loadErrorRef,
    setStatusMessage,
    ensureStrongAccess,
    ensureIndexLoaded,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'settingsRef'
    | 'loadErrorRef'
    | 'setStatusMessage'
    | 'ensureStrongAccess'
    | 'ensureIndexLoaded'
  >,
  {
    isLoading,
    settings,
    updateSettings,
  }: {
    isLoading: boolean;
    settings: VaultSettings;
    updateSettings: (patch: Partial<VaultSettings>) => Promise<boolean>;
  },
) {
  const enabled = !!settings.autofillEnabled && !!settings.autofillCards;

  // On launch, a switch that is off means no card stays behind (an interrupted turn-off).
  const checkedAtLaunch = useRef(false);
  useEffect(() => {
    if (isLoading || checkedAtLaunch.current) return;
    checkedAtLaunch.current = true;
    if (settingsRef.current.autofillCards) return;
    void inCardQueue(() => clearAutofillCards()).catch((error: unknown) =>
      warn('Failed to clear autofill cards', error),
    );
  }, [isLoading, settingsRef]);

  // The vault is the source of truth: whatever changed a card (editor, delete, restore,
  // undo, import, backup restore…), the native copy follows. Every change to the entries
  // re-renders the provider, so this reads the current list.
  const signature = enabled
    ? JSON.stringify(entriesRef.current.filter(isCardEntry).map((e) => [e.id, cardRevision(e)]))
    : '';
  const core = useRef({ entriesRef, settingsRef, loadErrorRef }).current;
  const sync = useCallback(() => {
    void reconcileCards(core).catch((error: unknown) => warn('Failed to sync cards to autofill', error));
  }, [core]);
  useEffect(() => {
    if (!isLoading && enabled) sync();
  }, [isLoading, enabled, signature, sync]);
  // Also on return: a card the autofill service found damaged is copied again.
  useEffect(() => {
    if (isLoading || !enabled) return;
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') sync();
    });
    return () => subscription.remove();
  }, [isLoading, enabled, sync]);

  const setCardAutofillEnabled = useCallback(
    async (next: boolean) => {
      if (!next) {
        // Persist "off" BEFORE wiping: a failed save must never leave the setting stored as
        // on with an empty native store.
        if (!(await updateSettings({ autofillCards: false }))) {
          return true;
        }
        try {
          await inCardQueue(() => clearAutofillCards());
        } catch (error) {
          // Saying "off" while copies are still there would leave stale cards fillable.
          warn('Failed to clear autofill cards', error);
          await updateSettings({ autofillCards: true });
          setStatusMessage({ tone: 'error', text: 'Could not turn off card filling. Please try again.' });
          return true;
        }
        return false;
      }

      if (!settingsRef.current.autofillEnabled || !isCardAutofillSupported()) {
        setStatusMessage({ tone: 'error', text: 'Turn on autofill first.' });
        return false;
      }
      // Mirroring replaces the native store with what the vault lists.
      if (!ensureIndexLoaded()) {
        return false;
      }
      // Always authenticate: this copies card numbers and security codes.
      if (!(await ensureStrongAccess('Authenticate to fill payment cards'))) {
        return false;
      }

      let unreadable = 0;
      try {
        await inCardQueue(async () => {
          const loaded = await mapWithConcurrency(
            entriesRef.current.filter(isCardEntry),
            BULK_READ_CONCURRENCY,
            async (entry) => {
              try {
                return await readAutofillCard(entry);
              } catch (error) {
                unreadable += 1;
                warn('Failed to read a card for autofill', error);
                return null;
              }
            },
          );
          await replaceAutofillCards(loaded.filter((card): card is AutofillCard => card !== null));
        });
      } catch (error) {
        warn('Failed to copy cards to autofill', error);
        setStatusMessage({ tone: 'error', text: 'Could not turn on card filling. Please try again.' });
        return false;
      }

      if (!(await updateSettings({ autofillCards: true }))) {
        // Stored as off, so the copies must not stay behind.
        await inCardQueue(() => clearAutofillCards()).catch((error: unknown) =>
          warn('Failed to clear autofill cards after a failed save', error),
        );
        return false;
      }
      if (unreadable > 0) {
        setStatusMessage({
          tone: 'error',
          text: `Card filling is on. ${unreadable} ${unreadable === 1 ? 'card' : 'cards'} couldn’t be read and won’t fill.`,
        });
      }
      return true;
    },
    [
      ensureIndexLoaded,
      ensureStrongAccess,
      entriesRef,
      setStatusMessage,
      settingsRef,
      updateSettings,
    ],
  );

  return { setCardAutofillEnabled };
}
