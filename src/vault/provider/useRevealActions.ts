import { MutableRefObject, useCallback } from 'react';
import {
  loadPasswordHistory as loadStoredHistory,
  loadProtectedSecretValue,
  loadSecretFields,
  loadTotpUri,
} from '../../storage/vaultStorage';
import type { PasswordHistoryItem, SecretBundle, TotpParams } from '../../types';
import { BULK_READ_CONCURRENCY, mapWithConcurrency } from '../../utils/async';
import { ENTRY_TEMPLATES, resolveEntryKind } from '../templates';
import { generateTotp, isOpenWifi, parseTotp } from '../vaultHelpers';
import type { VaultCore } from './types';
import type { useActivity } from './useActivity';
import type { useClipboard } from './useClipboard';

/**
 * The Codes view opened right after a device-auth unlock doesn't prompt a second
 * time in a row. Only `revealAllTotp` uses this; every other reveal still asks.
 */
const CODES_AFTER_UNLOCK_MS = 15_000;

/** Reveal and copy actions (every one of them behind the reveal-auth gate). */
export function useRevealActions(
  {
    entriesRef,
    setStatusMessage,
    ensureAccess,
  }: Pick<VaultCore, 'entriesRef' | 'setStatusMessage' | 'ensureAccess'>,
  {
    recordViewed,
    recordCopied,
  }: Pick<ReturnType<typeof useActivity>, 'recordViewed' | 'recordCopied'>,
  { copyValue }: Pick<ReturnType<typeof useClipboard>, 'copyValue'>,
  /** When the vault was last unlocked with device auth (0 = never); reset on lock. */
  unlockedByAuthAtRef: MutableRefObject<number>,
) {

  /** Passkey private keys never leave secure storage except for native sync and backups. */
  const isPasskeyId = useCallback(
    (id: string) => entriesRef.current.find((item) => item.id === id)?.kind === 'passkey',
    [],
  );

  /** Passkey refusal + reveal auth (per settings). */
  const authorizeReveal = useCallback(
    async (id: string) => {
      if (isPasskeyId(id)) {
        setStatusMessage({
          tone: 'info',
          text: "A passkey’s private key can’t be shown or copied.",
        });
        return false;
      }
      return ensureAccess('Authenticate to reveal this secret');
    },
    [ensureAccess, isPasskeyId],
  );

  /** The primary value as revealed, or null (with an error status) when it can't be read. */
  const resolveRevealedValue = useCallback((id: string, stored: string | null) => {
    const entry = entriesRef.current.find((item) => item.id === id);
    // An open Wi-Fi network and a code-only login have no stored value; that's not an error.
    const value = stored ?? (entry && (isOpenWifi(entry) || entry.codeOnly) ? '' : null);
    if (value === null) {
      setStatusMessage({
        tone: 'error',
        text: 'This entry could not be loaded from secure storage.',
      });
    }
    return value;
  }, []);

  const revealSecret = useCallback(
    async (id: string, record = true) => {
      if (!(await authorizeReveal(id))) {
        return null;
      }
      const value = resolveRevealedValue(id, await loadProtectedSecretValue(id));
      if (value === null) {
        return null;
      }
      setStatusMessage(null);
      if (record) {
        recordViewed(id);
      }
      return value;
    },
    [authorizeReveal, recordViewed, resolveRevealedValue],
  );

  const revealSecretBundle = useCallback(
    async (id: string, options?: { strict?: boolean }): Promise<SecretBundle | null> => {
      if (!(await authorizeReveal(id))) {
        return null;
      }
      // One round trip after auth: value, secret fields and 2FA in parallel.
      const [stored, secretFields, totp] = await Promise.all([
        loadProtectedSecretValue(id, options),
        loadSecretFields(id, options),
        loadTotpUri(id, options),
      ]);
      const secret = resolveRevealedValue(id, stored);
      if (secret === null) {
        return null;
      }
      setStatusMessage(null);
      recordViewed(id);
      return { secret, secretFields, totp };
    },
    [authorizeReveal, recordViewed, resolveRevealedValue],
  );

  const revealTotp = useCallback(
    async (id: string): Promise<TotpParams | null> => {
      const didAuthenticate = await ensureAccess(
        'Authenticate to show the 2FA code',
      );
      if (!didAuthenticate) {
        return null;
      }
      const uri = await loadTotpUri(id);
      const params = uri ? parseTotp(uri) : null;
      if (!params) {
        setStatusMessage({ tone: 'error', text: 'No 2FA secret saved.' });
        return null;
      }
      setStatusMessage(null);
      recordViewed(id);
      return params;
    },
    [ensureAccess, recordViewed],
  );

  /**
   * The Codes view: every entry's 2FA parameters after ONE auth prompt (per the
   * reveal setting). Null on cancel. Not stamped as "viewed" (opening the list
   * of codes isn't using each entry). The caller keeps the result in component
   * state only and drops it on lock.
   */
  const revealAllTotp = useCallback(async (): Promise<Record<string, TotpParams> | null> => {
    const withTotp = entriesRef.current.filter((entry) => entry.hasTotp);
    if (withTotp.length === 0) {
      return {};
    }
    const justUnlocked = Date.now() - unlockedByAuthAtRef.current < CODES_AFTER_UNLOCK_MS;
    const didAuthenticate =
      justUnlocked || (await ensureAccess('Authenticate to show your 2FA codes'));
    if (!didAuthenticate) {
      return null;
    }
    const loaded = await mapWithConcurrency(withTotp, BULK_READ_CONCURRENCY, async (entry) => {
      const uri = await loadTotpUri(entry.id).catch(() => null);
      return [entry.id, uri ? parseTotp(uri) : null] as const;
    });
    const result: Record<string, TotpParams> = {};
    let unreadable = 0;
    for (const [id, params] of loaded) {
      if (params) result[id] = params;
      else unreadable += 1;
    }
    setStatusMessage(
      unreadable > 0
        ? {
            tone: 'error',
            text: `${unreadable} 2FA ${unreadable === 1 ? 'code' : 'codes'} couldn’t be read.`,
          }
        : null,
    );
    return result;
  }, [ensureAccess]);


  const copySecret = useCallback(
    async (id: string) => {
      const value = await revealSecret(id, false);
      if (value === '') {
        setStatusMessage({ tone: 'info', text: 'This network has no password.' });
        return false;
      }
      if (!value) {
        return false;
      }
      const entry = entriesRef.current.find((item) => item.id === id);
      const kind = entry ? resolveEntryKind(entry) : 'login';
      const noun =
        kind === 'card' || kind === 'apiKey' || kind === 'note'
          ? ENTRY_TEMPLATES[kind].primaryLabel
          : 'Password';
      const copied = await copyValue(value, noun);
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, recordCopied, revealSecret],
  );

  const copyUsername = useCallback(
    async (id: string) => {
      const username = entriesRef.current
        .find((entry) => entry.id === id)
        ?.username?.trim();
      if (!username) {
        setStatusMessage({ tone: 'error', text: 'No username saved.' });
        return false;
      }
      return copyValue(username, 'Username');
    },
    [copyValue],
  );

  const copyField = useCallback(
    async (id: string, key: string) => {
      const field = entriesRef.current
        .find((entry) => entry.id === id)
        ?.fields?.find((item) => item.key === key);
      const value = field?.value?.trim();
      if (!field || !value) {
        setStatusMessage({ tone: 'error', text: 'Nothing to copy.' });
        return false;
      }
      return copyValue(value, field.label);
    },
    [copyValue],
  );

  const copySecretField = useCallback(
    async (id: string, key: string) => {
      if (isPasskeyId(id)) {
        return false;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to copy this value',
      );
      if (!didAuthenticate) {
        return false;
      }
      const fields = await loadSecretFields(id);
      const field = fields.find((item) => item.key === key);
      if (!field || !field.value) {
        setStatusMessage({
          tone: 'error',
          text: 'This value could not be loaded from secure storage.',
        });
        return false;
      }
      const copied = await copyValue(field.value, field.label);
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, ensureAccess, isPasskeyId, recordCopied],
  );

  const copyTotpCode = useCallback(
    async (id: string) => {
      const params = await revealTotp(id);
      if (!params) {
        return false;
      }
      const { code } = generateTotp(params);
      const copied = await copyValue(code, '2FA code');
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, recordCopied, revealTotp],
  );

  /**
   * Copies the current code for parameters the Codes view already revealed
   * (after its auth), so tapping a visible code doesn't prompt again. Computes
   * the code now, never a stale one from the screen.
   */
  const copyTotpValue = useCallback(
    async (id: string, params: TotpParams) => {
      if (!entriesRef.current.some((entry) => entry.id === id && entry.hasTotp)) {
        return false;
      }
      const { code } = generateTotp(params);
      const copied = await copyValue(code, '2FA code');
      if (copied) {
        recordCopied(id);
      }
      return copied;
    },
    [copyValue, recordCopied],
  );

  const loadPasswordHistory = useCallback(
    async (id: string): Promise<PasswordHistoryItem[] | null> => {
      if (isPasskeyId(id)) {
        return null;
      }
      const didAuthenticate = await ensureAccess(
        'Authenticate to view password history',
      );
      if (!didAuthenticate) {
        return null;
      }
      setStatusMessage(null);
      return loadStoredHistory(id);
    },
    [ensureAccess, isPasskeyId],
  );

  const copyHistoryValue = useCallback(
    async (id: string, index: number) => {
      const history = await loadPasswordHistory(id);
      const item = history?.[index];
      if (!item) {
        return false;
      }
      return copyValue(item.value, 'Previous password');
    },
    [copyValue, loadPasswordHistory],
  );


  return {
    revealSecret,
    revealSecretBundle,
    revealTotp,
    revealAllTotp,
    copySecret,
    copyUsername,
    copyField,
    copySecretField,
    copyTotpCode,
    copyTotpValue,
    loadPasswordHistory,
    copyHistoryValue,
  };
}
