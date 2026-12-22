import * as FileSystem from 'expo-file-system/legacy';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import {
  CHANGES_FILE_NAME,
  mergeUpdate,
  parseChangesPayload,
  planChanges,
  uniqueLabel,
  willApply,
  type BrowserChange,
  type ChangePlanItem,
  type ChangesPayload,
} from '../../backup/changesData';
import { loadAutoBackupKeyRecord, loadAutoBackupState } from '../../storage/autoBackupStorage';
import { addHandledChangeIds, loadHandledChangeIds } from '../../storage/handledChangesStorage';
import {
  loadPasswordHistory as loadStoredHistory,
  loadProtectedSecretValue,
  loadTotpUri,
  saveSecretEntry,
} from '../../storage/vaultStorage';
import type { SecretSummary } from '../../types';
import { sanitizeAppCerts } from '../appCerts';
import { createEmptyDraft, createSecretEntry, toSecretSummary, withListedAttachments } from '../vaultHelpers';
import { warn } from './helpers';
import { loadBackupModule } from './lazyModules';
import type { VaultCore } from './types';
import type { useAutofillSync } from './useAutofillSync';

/** What screens see of a changes file: no values, only what would change. */
export type BrowserChangesView = {
  source: 'folder' | 'file';
  deviceName: string;
  createdAt: string;
  /** The file isn't encrypted with the automatic-backup key: ask for the backup password. */
  needsPassword: boolean;
  items: ChangePlanItem[];
};

type Loaded = {
  uri: string;
  source: 'folder' | 'file';
  /** Encrypted text, kept to retry with a password. */
  text: string;
  payload: ChangesPayload | null;
};

/**
 * Changes from the Chrome extension (src/backup/changesData.ts). The decrypted file (it holds
 * passwords) lives only in a ref and is dropped on lock; screens get a value-free view.
 * Applying always asks for device auth.
 */
export function useBrowserChanges(
  {
    entriesRef,
    trashedEntriesRef,
    sessionLockedRef,
    loadErrorRef,
    setEntries,
    setStatusMessage,
    markBackupDirty,
    ensureStrongAccess,
    ensureIndexLoaded,
  }: Pick<
    VaultCore,
    | 'entriesRef'
    | 'trashedEntriesRef'
    | 'sessionLockedRef'
    | 'loadErrorRef'
    | 'setEntries'
    | 'setStatusMessage'
    | 'markBackupDirty'
    | 'ensureStrongAccess'
    | 'ensureIndexLoaded'
  >,
  { syncAutofillEntry }: Pick<ReturnType<typeof useAutofillSync>, 'syncAutofillEntry'>,
  { isLoading, sessionLocked }: { isLoading: boolean; sessionLocked: boolean },
) {
  const [view, setView] = useState<BrowserChangesView | null>(null);
  const loadedRef = useRef<Loaded | null>(null);
  const generationRef = useRef(0);

  const plan = useCallback(async (payload: ChangesPayload, include: ReadonlySet<string> = new Set()) => {
    const handled = new Set(await loadHandledChangeIds());
    const trashed = new Set(trashedEntriesRef.current.map((e) => e.id));
    return planChanges(entriesRef.current, payload.changes, handled, include).map((item) =>
      item.op === 'create' && trashed.has(item.entryId) ? { ...item, status: 'exists' as const } : item,
    );
  }, []);

  const showLoaded = useCallback(
    async (loaded: Loaded, include?: ReadonlySet<string>) => {
      const p = loaded.payload;
      setView({
        source: loaded.source,
        deviceName: p?.deviceName || 'Chrome',
        createdAt: p?.createdAt ?? '',
        needsPassword: !p,
        items: p ? await plan(p, include) : [],
      });
    },
    [plan],
  );

  /** Drops the decrypted file (lock, done, discard). */
  const forget = useCallback(() => {
    generationRef.current += 1;
    loadedRef.current = null;
    setView(null);
  }, []);

  const removeFile = useCallback(async (loaded: Loaded) => {
    try {
      if (loaded.source === 'file') {
        // The picker's cache copy; the original is the user's.
        await loadBackupModule().deleteBackupFile(loaded.uri);
      } else {
        // A SAF document (Android) or a file in the app's own Backups folder (iOS).
        await FileSystem.deleteAsync(loaded.uri, { idempotent: true });
      }
    } catch (error) {
      // The ids are recorded as handled, so a file left behind is ignored next time.
      warn('Could not delete the changes file', error);
    }
  }, []);

  /** Decrypts with the automatic-backup key when it fits; null payload = needs the password. */
  const open = useCallback(async (text: string): Promise<ChangesPayload | null> => {
    const backup = loadBackupModule();
    const record = await loadAutoBackupKeyRecord().catch(() => null);
    if (!record) return null;
    const key = backup.base64ToBytes(record.key);
    try {
      const plain = await backup.decryptWithKeyMaterial(
        text,
        { key, salt: backup.base64ToBytes(record.salt), iterations: record.iterations },
        backup.CHANGES_FORMAT,
      );
      if (plain === null) return null;
      const payload = parseChangesPayload(plain);
      if (!payload) throw new Error('unreadable changes file');
      return payload;
    } finally {
      key.fill(0);
    }
  }, []);

  const scanningRef = useRef(false);
  /**
   * Looks for a changes file in the automatic-backup folder (Android SAF folders and the
   * app's own iOS folder; an iOS bookmarked folder can't be read here yet: use the file
   * picker). Quiet: errors only log.
   */
  const scanBrowserChanges = useCallback(async () => {
    if (scanningRef.current || sessionLockedRef.current || loadErrorRef.current) return;
    if (loadedRef.current) return; // one at a time: finish the one on screen first
    scanningRef.current = true;
    const generation = generationRef.current;
    try {
      const state = await loadAutoBackupState();
      const folder = state.folderUri;
      if (!folder || folder.startsWith('ios-bookmark://')) return;
      const backup = loadBackupModule();
      const listing = await backup.listBackupFolder(folder);
      const uri = listing.find((u) => CHANGES_FILE_NAME.test(backup.fileNameFromUri(u)));
      if (!uri) return;
      const text = await FileSystem.readAsStringAsync(uri);
      if (text.length > 4 * 1024 * 1024) return;
      const payload = await open(text);
      if (generation !== generationRef.current || sessionLockedRef.current) return;
      const loaded: Loaded = { uri, source: 'folder', text, payload };
      if (payload) {
        const items = await plan(payload);
        if (items.length === 0) {
          // Everything in it is already handled: the extension rewrote it before seeing our backup.
          await removeFile(loaded);
          return;
        }
      }
      loadedRef.current = loaded;
      await showLoaded(loaded);
    } catch (error) {
      warn('Could not check the backup folder for changes from Chrome', error);
    } finally {
      scanningRef.current = false;
    }
  }, [open, plan, removeFile, showLoaded]);

  /** A changes file picked by the user (Backup screen). False when it can't be read. */
  const openBrowserChangesFile = useCallback(
    async (uri: string): Promise<boolean> => {
      forget();
      const generation = generationRef.current;
      try {
        const backup = loadBackupModule();
        const text = await backup.readBackupFile(uri);
        backup.parseBackupFile(text, backup.CHANGES_FORMAT);
        const payload = await open(text);
        if (generation !== generationRef.current || sessionLockedRef.current) {
          await backup.deleteBackupFile(uri);
          return false;
        }
        loadedRef.current = { uri, source: 'file', text, payload };
        await showLoaded(loadedRef.current);
        return true;
      } catch (error) {
        warn('Could not read a changes file', error);
        setStatusMessage({ tone: 'error', text: 'That isn’t a changes file from Secret Vault for Chrome.' });
        await loadBackupModule().deleteBackupFile(uri);
        return false;
      }
    },
    [forget, open, showLoaded],
  );

  /** Opens the file with the backup password. False on a wrong password. */
  const unlockBrowserChanges = useCallback(
    async (password: string): Promise<boolean> => {
      const loaded = loadedRef.current;
      if (!loaded || loaded.payload) return !!loaded;
      try {
        const backup = loadBackupModule();
        const plain = await backup.decryptBackup(loaded.text, password, backup.CHANGES_FORMAT);
        const payload = parseChangesPayload(plain);
        if (!payload) {
          setStatusMessage({ tone: 'error', text: 'This changes file is from a newer version. Update Secret Vault.' });
          return false;
        }
        if (loadedRef.current !== loaded) return false;
        loaded.payload = payload;
        await showLoaded(loaded);
        return true;
      } catch {
        return false;
      }
    },
    [showLoaded],
  );

  /** Re-plans with the conflicts the user ticked (later edits of the same item chain onto them). */
  const replanBrowserChanges = useCallback(
    async (include: string[]) => {
      const loaded = loadedRef.current;
      if (loaded?.payload) await showLoaded(loaded, new Set(include));
    },
    [showLoaded],
  );

  const finish = useCallback(
    async (loaded: Loaded, payload: ChangesPayload) => {
      // Every change in the file is now handled: applied, declined, or not applicable.
      await addHandledChangeIds(payload.changes.map((c) => c.id));
      // The next backup carries the handled ids to the extension, even if nothing changed.
      markBackupDirty();
      await removeFile(loaded);
      forget();
    },
    [forget, markBackupDirty, removeFile],
  );

  const applyOne = useCallback(
    async (change: BrowserChange): Promise<SecretSummary> => {
      const now = new Date().toISOString();
      const others = entriesRef.current.filter((e) => e.id !== change.entryId);
      if (change.op === 'create') {
        const f = change.fields;
        const created = createSecretEntry({
          ...createEmptyDraft('login'),
          id: change.entryId,
          label: uniqueLabel(f.label, others.map((e) => e.label)),
          username: f.username,
          secret: f.password,
          websites: f.websites.join(' '),
          notes: f.notes,
        });
        const entry = {
          ...created,
          createdAt: change.at,
          updatedAt: change.at,
          passwordChangedAt: change.at,
          historyCount: 0,
          // Shown with the "New" marker until opened, like one-tap autofill saves.
          needsReview: true,
        };
        await saveSecretEntry(entry);
        const summary = toSecretSummary(entry);
        await syncAutofillEntry(summary, entry.secret, null);
        return summary;
      }
      const target = entriesRef.current.find((e) => e.id === change.entryId);
      if (!target) throw new Error('missing entry');
      // Strict: a failed read must abort, not erase the history or the 2FA mirror.
      const [secret, history, totp] = await Promise.all([
        loadProtectedSecretValue(target.id, { strict: true }),
        loadStoredHistory(target.id, { strict: true }),
        target.hasTotp ? loadTotpUri(target.id, { strict: true }) : Promise.resolve(null),
      ]);
      const merged = mergeUpdate(target, secret ?? '', history, change, now);
      const label =
        change.set.label !== undefined ? uniqueLabel(merged.summary.label, others.map((e) => e.label)) : merged.summary.label;
      const summary: SecretSummary = {
        ...merged.summary,
        label,
        appCerts: sanitizeAppCerts(target.appCerts, merged.summary.websites),
      };
      await saveSecretEntry({ ...summary, secret: merged.secret, history: merged.history });
      await syncAutofillEntry(summary, merged.secret, totp);
      return summary;
    },
    [syncAutofillEntry],
  );

  const applyInFlightRef = useRef(false);
  /**
   * Always auth. Applies the ready changes plus the conflicts in `include`, in file order;
   * every other change in the file is declined. Returns how many were applied, or null.
   */
  const applyBrowserChanges = useCallback(
    async (include: string[]): Promise<number | null> => {
      const loaded = loadedRef.current;
      const payload = loaded?.payload;
      if (!loaded || !payload || applyInFlightRef.current) return null;
      if (!ensureIndexLoaded()) return null;
      applyInFlightRef.current = true;
      try {
        if (!(await ensureStrongAccess('Confirm to apply changes from Chrome'))) return null;
        if (loadedRef.current !== loaded) return null;
        const chosen = new Set(include);
        const items = await plan(payload, chosen);
        const toApply = new Set(items.filter((i) => willApply(i, chosen)).map((i) => i.changeId));
        const appliedIds: string[] = [];
        let failed = 0;
        // Later edits of an item chain onto earlier ones: after a failure, hold them back too.
        const blocked = new Set<string>();
        for (const change of payload.changes) {
          if (!toApply.has(change.id)) continue;
          if (blocked.has(change.entryId)) {
            failed += 1;
            continue;
          }
          try {
            const summary = await applyOne(change);
            setEntries((current) => [
              withListedAttachments(summary, current),
              ...current.filter((e) => e.id !== summary.id),
            ]);
            appliedIds.push(change.id);
          } catch (error) {
            warn('Failed to apply a change from Chrome', error);
            blocked.add(change.entryId);
            failed += 1;
          }
        }
        const applied = appliedIds.length;
        if (applied > 0) markBackupDirty();
        if (failed > 0) {
          // Keep the file so the failed ones can be tried again; the applied ones are done
          // (recorded now, or a retry would see their item as changed and call it a conflict).
          await addHandledChangeIds(appliedIds);
          setStatusMessage({
            tone: 'error',
            text: `${failed} ${failed === 1 ? 'change' : 'changes'} from Chrome couldn’t be applied. Please try again.`,
          });
          await showLoaded(loaded, chosen);
          return applied;
        }
        await finish(loaded, payload);
        setStatusMessage({
          tone: 'success',
          text:
            applied === 0
              ? 'No changes applied.'
              : `Applied ${applied} ${applied === 1 ? 'change' : 'changes'} from Chrome.`,
        });
        return applied;
      } finally {
        applyInFlightRef.current = false;
      }
    },
    [applyOne, ensureIndexLoaded, ensureStrongAccess, finish, markBackupDirty, plan, showLoaded],
  );

  /** Declines every change in the file (Chrome drops them after the next backup). */
  const discardBrowserChanges = useCallback(async () => {
    const loaded = loadedRef.current;
    if (!loaded) return;
    if (!loaded.payload) {
      // Can't read it (another password): just set it aside for now.
      forget();
      return;
    }
    await finish(loaded, loaded.payload);
    setStatusMessage({ tone: 'info', text: 'Changes from Chrome discarded.' });
  }, [finish, forget]);

  // No decrypted changes survive a lock. Look for a changes file after unlocking, and
  // whenever the app comes back to the front.
  useEffect(() => {
    if (sessionLocked) forget();
    else if (!isLoading) void scanBrowserChanges();
  }, [forget, isLoading, sessionLocked, scanBrowserChanges]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active' && !sessionLockedRef.current) void scanBrowserChanges();
    });
    return () => sub.remove();
  }, [scanBrowserChanges]);

  return {
    browserChanges: view,
    forgetBrowserChanges: forget,
    scanBrowserChanges,
    openBrowserChangesFile,
    unlockBrowserChanges,
    replanBrowserChanges,
    applyBrowserChanges,
    discardBrowserChanges,
  };
}
