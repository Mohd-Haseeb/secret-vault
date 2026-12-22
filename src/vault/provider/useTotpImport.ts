import { useCallback, useRef } from 'react';
import {
  loadProtectedSecretValue,
  PersistedSecret,
  saveSecretEntries,
  saveSecretEntry,
} from '../../storage/vaultStorage';
import type { SecretSummary, TotpImportItem } from '../../types';
import { uniqueImportLabel } from '../totpImportPlan';
import { resolveEntryKind } from '../templates';
import {
  createEmptyDraft,
  createSecretEntry,
  parseTotp,
  serializeTotp,
  toSecretSummary,
  withListedAttachments,
} from '../vaultHelpers';
import { warn } from './helpers';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';

const codes = (n: number) => `${n} ${n === 1 ? 'code' : 'codes'}`;

/** One entry to write, with what the autofill copy needs. */
type Planned = { entry: PersistedSecret & { totp: string }; isNew: boolean };

/** Saves accounts from a Google Authenticator export. */
export function useTotpImport(
  core: VaultCore,
  { syncAutofillEntry }: Pick<ReturnType<typeof useAutofillSync>, 'syncAutofillEntry'>,
) {
  const {
    entriesRef,
    sessionLockedRef,
    setEntries,
    setStatusMessage,
    markBackupDirty,
    ensureStrongAccess,
    ensureIndexLoaded,
  } = core;
  const inFlightRef = useRef(false);

  const run = useCallback(
    async (items: readonly TotpImportItem[]) => {
      // New entries must not duplicate names in a vault that couldn't be read.
      if (items.length === 0 || !ensureIndexLoaded()) return null;
      if (!(await ensureStrongAccess('Confirm to import 2FA codes'))) return null;
      if (sessionLockedRef.current) return null;

      const planned: Planned[] = [];
      const used = new Set<string>();
      const taken = entriesRef.current.map((entry) => ({ id: entry.id, label: entry.label }));
      for (const item of items) {
        const params = parseTotp(serializeTotp(item.params));
        if (!params) continue;
        const totp = serializeTotp(params);
        // A login that is gone, or already taken by an earlier item, gets a new entry instead:
        // the code must not be lost.
        const target = item.targetId
          ? entriesRef.current.find(
              (entry) => entry.id === item.targetId && resolveEntryKind(entry) === 'login',
            )
          : undefined;
        if (target && !used.has(target.id)) {
          used.add(target.id);
          try {
            // Strict: a failed read must not overwrite the password with an empty value.
            const secret = (await loadProtectedSecretValue(target.id, { strict: true })) ?? '';
            if (!secret && !target.codeOnly) throw new Error('The password could not be read');
            // Secret fields and history are left out, so their stored values stay as they are.
            planned.push({
              isNew: false,
              entry: {
                ...target,
                updatedAt: new Date().toISOString(),
                hasTotp: true,
                codeOnly: secret ? undefined : true,
                secret,
                totp,
              },
            });
          } catch (error) {
            warn('Failed to read a login for a 2FA import', error);
          }
          continue;
        }
        // From the item, not the re-parsed URI: an account containing ":" would be split there.
        const account = item.params.account ?? '';
        const label = uniqueImportLabel(item.label.trim() || '2FA code', account, taken);
        const entry = createSecretEntry({
          ...createEmptyDraft('login'),
          label,
          username: account,
          totp,
        });
        taken.push({ id: entry.id, label });
        planned.push({ isNew: true, entry: { ...entry, totp } });
      }

      let saved = planned;
      try {
        // One index write for the whole import.
        await saveSecretEntries(planned.map((p) => p.entry));
      } catch (error) {
        warn('Failed to save imported 2FA codes together', error);
        // Save what can be saved, so the report says exactly which ones are in the vault.
        saved = [];
        for (const p of planned) {
          try {
            await saveSecretEntry(p.entry);
            saved.push(p);
          } catch (single) {
            warn('Failed to save an imported 2FA code', single);
          }
        }
      }

      const failed = items.length - saved.length;
      if (saved.length === 0) {
        setStatusMessage({
          tone: 'error',
          text: 'Couldn’t save the codes. Keep them in Google Authenticator and try again.',
        });
        return null;
      }
      const summaries: SecretSummary[] = saved.map((p) => toSecretSummary(p.entry));
      const ids = new Set(summaries.map((summary) => summary.id));
      setEntries((current) => [
        ...summaries.map((summary) => withListedAttachments(summary, current)),
        ...current.filter((entry) => !ids.has(entry.id)),
      ]);
      markBackupDirty();
      for (let i = 0; i < saved.length; i += 1) {
        await syncAutofillEntry(summaries[i], saved[i].entry.secret, saved[i].entry.totp);
      }
      setStatusMessage(
        failed > 0
          ? { tone: 'error', text: `Added ${codes(saved.length)}. ${codes(failed)} couldn’t be saved.` }
          : { tone: 'success', text: `Added ${codes(saved.length)}.` },
      );
      const created = saved.filter((p) => p.isNew).length;
      return { created, updated: saved.length - created };
    },
    [ensureIndexLoaded, ensureStrongAccess, markBackupDirty, setEntries, syncAutofillEntry],
  );

  const importTotpAccounts = useCallback(
    async (items: readonly TotpImportItem[]): Promise<{ created: number; updated: number } | null> => {
      // A double tap must not run two auth prompts and save everything twice.
      if (inFlightRef.current) return null;
      inFlightRef.current = true;
      try {
        return await run(items);
      } catch (error) {
        warn('Failed to import 2FA codes', error);
        setStatusMessage({ tone: 'error', text: 'Couldn’t save the codes. Please try again.' });
        return null;
      } finally {
        inFlightRef.current = false;
      }
    },
    [run],
  );

  return { importTotpAccounts };
}
