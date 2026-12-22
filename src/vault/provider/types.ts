import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { MetadataPatch } from '../../storage/vaultStorage';
import type { SecretSummary, StatusMessage, VaultSettings } from '../../types';

/**
 * What every domain hook needs from the provider core: the latest-value refs, the
 * state setters and the access gates. All members are stable for the provider's
 * lifetime (refs, state setters, `useCallback`s with stable deps), so hooks can list
 * them in dependency arrays without making actions unstable.
 */
export type VaultCore = {
  entriesRef: MutableRefObject<SecretSummary[]>;
  trashedEntriesRef: MutableRefObject<SecretSummary[]>;
  settingsRef: MutableRefObject<VaultSettings>;
  loadErrorRef: MutableRefObject<string | null>;
  sessionLockedRef: MutableRefObject<boolean>;
  /** The vault can lock: device auth exists or a vault password is set. */
  supportsAuthRef: MutableRefObject<boolean>;
  /** The phone itself has a screen lock or biometrics (native autofill needs that). */
  deviceAuthRef: MutableRefObject<boolean>;
  /** When the app last opened a system screen itself (0 = never / consumed). */
  settingsExcursionStartedAtRef: MutableRefObject<number>;
  setEntries: (updater: (current: SecretSummary[]) => SecretSummary[]) => void;
  setTrashedEntries: (updater: (current: SecretSummary[]) => SecretSummary[]) => void;
  applyPatchesToState: (patches: readonly MetadataPatch[]) => void;
  setStatusMessage: Dispatch<SetStateAction<StatusMessage | null>>;
  markBackupDirty: () => void;
  authenticateForAccess: (promptMessage: string) => Promise<boolean>;
  /** Auth when settings require it (reveal-style actions). */
  ensureAccess: (promptMessage: string) => Promise<boolean>;
  /** Auth whenever the device supports it, regardless of settings. */
  ensureStrongAccess: (promptMessage: string) => Promise<boolean>;
  /** A vault password is set (or its record couldn't be read, which counts as set). */
  gatePasswordOn: () => boolean;
  /** Refuses (with a status message) while the index couldn't be read. */
  ensureIndexLoaded: () => boolean;
};
