import React from 'react';
import { Platform, StyleProp, ViewStyle } from 'react-native';
import type { SecretSummary } from '../../types';
import { VaultState } from '../../vault/contract';
import { backupStale } from '../../vault/backupReminder';
import { entryExpiryMs, formatIsoDay } from '../../vault/expiry';
import { useBackupReminder } from '../../vault/useBackupReminder';
import { useDueReminders } from '../../vault/useDueReminders';
import { formatRelativeTime } from '../../vault/vaultHelpers';
import { useVaultState } from '../../vault/VaultProvider';
import { Callout } from '../ui';

/** "Turn on automatic backups" stays hidden this long after it is dismissed. */
export const BACKUP_NUDGE_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

/** The backup error to show, only when backups are on and set up (a string, so selecting it is cheap). */
export function selectBackupError({ autoBackup: b }: VaultState): string | null {
  return b.ready && b.enabled && b.configured && b.lastError ? b.lastError : null;
}

/** The last successful backup (ISO) when changes have gone unbacked-up for over a week, else null. */
export function selectBackupStaleSince({ autoBackup: b }: VaultState): string | null {
  return backupStale(b) ? b.lastSuccessAt : null;
}

/** null until the auto-backup status has loaded. */
export function selectBackupOn({ autoBackup: b }: VaultState): boolean | null {
  return b.ready ? b.enabled && b.configured : null;
}

/** "3 changes from Chrome on Linux", or null when there's nothing to review (a string, cheap to select). */
export function selectBrowserChangesTitle({ browserChanges: c }: VaultState): string | null {
  if (!c) return null;
  const n = c.items.length;
  if (c.needsPassword) return `Changes from ${c.deviceName}`;
  if (n === 0) return null;
  return `${n} ${n === 1 ? 'change' : 'changes'} from ${c.deviceName}`;
}

export function selectAutofillNeedsSetup({ autofill, settings }: VaultState): boolean {
  return (
    Platform.OS === 'android' &&
    autofill.supported &&
    (!settings.autofillEnabled ||
      !autofill.serviceSelected ||
      autofill.browsers.some((b) => b.mode === 'off'))
  );
}

/** What a reminder was about, now that the vault is open and names may be shown. */
export function dueBannerText(due: readonly SecretSummary[], nowMs: number): { title: string; body: string } {
  const [first] = due;
  if (due.length === 1) {
    const expiry = entryExpiryMs(first);
    if (expiry === null) {
      return { title: `${first.label} is a year old`, body: 'Think about replacing this API key.' };
    }
    const date = formatIsoDay(first.fields?.find((f) => f.key === 'expiry')?.value.trim() ?? '');
    return expiry < nowMs
      ? { title: `${first.label} has expired`, body: `It was valid until ${date}.` }
      : { title: `${first.label} expires soon`, body: `It’s valid until ${date}.` };
  }
  const more = due.length - 2;
  const names =
    more > 0
      ? `${due[0].label}, ${due[1].label} and ${more} more`
      : `${due[0].label} and ${due[1].label}`;
  return { title: `${due.length} entries need a look`, body: `${names} expire soon or are due for a change.` };
}

type Props = {
  canNudge: boolean;
  nudgeDismissed: boolean | null;
  backupSnoozedUntil: number | null;
  onDismissAutofill: () => void;
  onSnoozeBackup: () => void;
  onOpenBackup: (section?: 'restore' | 'check') => void;
  onOpenSettings: () => void;
  onOpenBrowserChanges: () => void;
  onOpenEntry: (id: string) => void;
  onOpenHealth: () => void;
  style?: StyleProp<ViewStyle>;
};

/**
 * Computes whether a setup/backup nudge is active and renders at most one
 * prioritized Callout for `VaultListScreen`.
 */
export function useVaultBannerState(
  canNudge: boolean,
  nudgeDismissed: boolean | null,
  backupSnoozedUntil: number | null,
) {
  const autofillNeedsSetup = useVaultState(selectAutofillNeedsSetup);
  const backupError = useVaultState(selectBackupError);
  const backupOn = useVaultState(selectBackupOn);
  const backupStaleSince = useVaultState(selectBackupStaleSince);
  const passwordReminder = useBackupReminder();
  const browserChangesTitle = useVaultState(selectBrowserChangesTitle);
  const dueReminders = useDueReminders();

  const backupBroken = !!backupError;
  const backupNotSetUp =
    backupOn === false && backupSnoozedUntil !== null && Date.now() >= backupSnoozedUntil;
  const showAutofillNudge = autofillNeedsSetup && nudgeDismissed === false;

  const hasBanner =
    canNudge &&
    (!!browserChangesTitle ||
      backupBroken ||
      !!backupStaleSince ||
      dueReminders.due.length > 0 ||
      passwordReminder.due ||
      backupNotSetUp ||
      showAutofillNudge);

  return {
    hasBanner,
    browserChangesTitle,
    backupError,
    backupStaleSince,
    dueReminders,
    passwordReminder,
    backupNotSetUp,
    showAutofillNudge,
  };
}

const VaultBanners: React.FC<Props> = ({
  canNudge,
  nudgeDismissed,
  backupSnoozedUntil,
  onDismissAutofill,
  onSnoozeBackup,
  onOpenBackup,
  onOpenSettings,
  onOpenBrowserChanges,
  onOpenEntry,
  onOpenHealth,
  style,
}) => {
  const {
    hasBanner,
    browserChangesTitle,
    backupError,
    backupStaleSince,
    dueReminders: { due, dismiss },
    passwordReminder,
    backupNotSetUp,
    showAutofillNudge,
  } = useVaultBannerState(canNudge, nudgeDismissed, backupSnoozedUntil);

  if (!hasBanner) return null;

  if (browserChangesTitle) {
    return (
      <Callout
        icon="sync-outline"
        title={browserChangesTitle}
        body="Logins you saved or edited in Chrome are waiting. Nothing changes until you review them."
        actionLabel="Review"
        onAction={onOpenBrowserChanges}
        style={style}
      />
    );
  }

  if (backupError) {
    return (
      <Callout
        tone="danger"
        title={`Backup failed: ${backupError}`}
        body="Your latest changes aren’t backed up."
        actionLabel="Tap to fix"
        onAction={() => onOpenBackup()}
        style={style}
      />
    );
  }

  if (backupStaleSince) {
    return (
      <Callout
        tone="warning"
        icon="time-outline"
        title="Backups are behind"
        body={`Your last backup was ${formatRelativeTime(backupStaleSince, Date.now())}. Recent changes aren’t backed up yet.`}
        actionLabel="Open backups"
        onAction={() => onOpenBackup()}
        style={style}
      />
    );
  }

  if (due.length > 0) {
    const [only, ...others] = due;
    return (
      <Callout
        tone="warning"
        icon="calendar-outline"
        {...dueBannerText(due, Date.now())}
        actionLabel={others.length === 0 ? 'Open' : 'Open Password health'}
        onAction={() => (others.length === 0 ? onOpenEntry(only.id) : onOpenHealth())}
        onDismiss={dismiss}
        style={style}
      />
    );
  }

  if (passwordReminder.due) {
    return (
      <Callout
        icon="key-outline"
        title="Do you still remember your backup password?"
        body="Secret Vault can’t recover it. A quick check takes a moment."
        actionLabel="Check it"
        onAction={() => onOpenBackup('check')}
        onDismiss={passwordReminder.snooze}
        style={style}
      />
    );
  }

  if (backupNotSetUp) {
    return (
      <Callout
        icon="shield-checkmark-outline"
        title="Turn on automatic backups"
        body="Keep an encrypted copy of your vault in a folder you choose, so a lost phone doesn’t mean lost secrets."
        actionLabel="Set up backups"
        onAction={() => onOpenBackup()}
        onDismiss={onSnoozeBackup}
        style={style}
      />
    );
  }

  if (showAutofillNudge) {
    return (
      <Callout
        icon="key-outline"
        title="Fill passwords automatically"
        body="Secret Vault can offer your logins in apps and browsers, unlocked with your fingerprint or screen lock."
        actionLabel="Set up autofill"
        onAction={onOpenSettings}
        onDismiss={onDismissAutofill}
        style={style}
      />
    );
  }

  return null;
};

export default VaultBanners;
