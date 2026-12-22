import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import { setUiNumber } from '../../storage/uiPrefs';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { autoBackupSummary } from '../../vault/autoBackupText';
import { useBackupReminder } from '../../vault/useBackupReminder';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import { Button, Callout, haptics, ListRow, Section, TextField, useConfirm } from '../ui';
import { animateNextLayout } from '../ui/motion';
import StrengthMeter from './StrengthMeter';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../../backup/constants';
import { useBackupPasswordForm } from './useBackupPasswordForm';

const NUDGE_SNOOZE_AFTER_OFF_MS = 365 * 24 * 60 * 60 * 1000;

/** Trailing glyph for a row that expands a form in place. */
export const ExpandChevron: React.FC<{ open: boolean }> = ({ open }) => {
  const { colors } = useTheme();
  return <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={20} color={colors.textMuted} />;
};

type Props = {
  /**
   * The password form (first setup, or "Change backup password") is collapsed
   * until the user asks for it. The Backup screen owns this so only one form,
   * and one primary button, is open at a time.
   */
  formOpen: boolean;
  onFormOpenChange: (open: boolean) => void;
  /** Open the "Check backup password" form on arrival (from the reminder banner). */
  startWithCheck?: boolean;
};

/** "Automatic backups" on the Backup screen: status, setup flow and management. */
const AutoBackupSection: React.FC<Props> = ({ formOpen, onFormOpenChange, startWithCheck }) => {
  const styles = useStyles();
  const status = useVaultState((s) => s.autoBackup);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const {
    chooseAutoBackupFolder,
    setAutoBackupPassword,
    setAutoBackupEnabled,
    runAutoBackupNow,
    checkAutoBackupPassword,
  } = useVaultActions();
  const reminder = useBackupReminder();
  const confirmAlert = useConfirm();
  const [checkOpen, setCheckOpen] = useState(startWithCheck === true);
  const [checkPw, setCheckPw] = useState('');
  const [checking, setChecking] = useState(false);
  /** null = not checked yet. `unavailable`: no stored key or it couldn't be read. */
  const [checkResult, setCheckResult] = useState<'match' | 'no-match' | 'unavailable' | null>(null);
  const confirmRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const form = useBackupPasswordForm();
  const { pw, confirm, setPw, setConfirm, onPwBlur, pwError, confirmError } = form;
  const [busy, setBusy] = useState<'folder' | 'setup' | 'run' | 'toggle' | null>(null);

  const isFirstLockRender = useRef(true);
  useEffect(() => {
    if (isFirstLockRender.current) {
      isFirstLockRender.current = false;
      return;
    }
    // The password form clears itself on lock (useBackupPasswordForm).
    setCheckPw('');
  }, [lockVersion]);

  const manage = status.enabled && status.configured;
  const showPasswordForm = formOpen;
  const changingPassword = manage && formOpen;
  const folderStep = !status.hasFolder; // Android needs a pick; iOS resolves immediately.

  const canSubmit = form.valid && !busy;

  const resetForm = form.clear;

  const setFormOpen = (open: boolean) => {
    animateNextLayout('expand');
    resetForm();
    onFormOpenChange(open);
  };

  // Switched on but not finished (or the key went missing): open the form once.
  const openedForSetup = useRef(false);
  const needsSetup = status.ready && status.enabled && !status.configured;
  useEffect(() => {
    if (!needsSetup || openedForSetup.current) return;
    openedForSetup.current = true;
    onFormOpenChange(true);
  }, [needsSetup, onFormOpenChange]);

  const chooseFolder = async () => {
    if (busy) return;
    setBusy('folder');
    try {
      if (await chooseAutoBackupFolder()) {
        haptics.success();
        // A new folder gets a fresh backup straight away when backups are on.
        if (manage) await runAutoBackupNow();
      }
    } finally {
      setBusy(null);
    }
  };

  const submitPassword = async () => {
    if (!canSubmit) return;
    setBusy('setup');
    try {
      if (!status.hasFolder && !(await chooseAutoBackupFolder())) return;
      if (!(await setAutoBackupPassword(pw))) {
        haptics.warning();
        return;
      }
      resetForm();
      onFormOpenChange(false);
      setBusy('run');
      if (await runAutoBackupNow()) haptics.success();
      else haptics.warning();
    } finally {
      setBusy(null);
    }
  };

  const toggleCheck = () => {
    animateNextLayout('expand');
    setCheckPw('');
    setCheckResult(null);
    setCheckOpen((open) => !open);
  };

  const runCheck = async () => {
    if (!checkPw || checking) return;
    setChecking(true);
    setCheckResult(null);
    try {
      const ok = await checkAutoBackupPassword(checkPw);
      if (ok === null) {
        setCheckResult('unavailable');
        haptics.warning();
        return;
      }
      setCheckResult(ok ? 'match' : 'no-match');
      if (ok) {
        haptics.success();
        reminder.markChecked();
      } else {
        haptics.warning();
      }
    } finally {
      // The typed password never outlives the check.
      setCheckPw('');
      setChecking(false);
    }
  };

  const runNow = async () => {
    if (busy) return;
    setBusy('run');
    try {
      if (await runAutoBackupNow()) haptics.success();
      else haptics.warning();
    } finally {
      setBusy(null);
    }
  };

  const toggle = (next: boolean) => {
    if (busy) return;
    if (next) {
      setBusy('toggle');
      void setAutoBackupEnabled(true).finally(() => setBusy(null));
      if (!status.configured && !formOpen) setFormOpen(true);
      return;
    }
    confirmAlert({
      title: 'Turn off backups?',
      message:
        'Secret Vault will stop backing up and delete the backup key from this phone. Files already in your backup folder stay and still open with your backup password. Without backups, losing this phone means losing your vault.',
      cancelText: 'Keep on',
      confirmText: 'Turn off',
      destructive: true,
      onConfirm: () => {
        if (busy) return;
        resetForm();
        onFormOpenChange(false);
        setBusy('toggle');
        void setAutoBackupEnabled(false)
          .then(() => {
            // Someone who turned backups off on purpose shouldn’t be nagged for a year.
            void setUiNumber('backupNudgeSnoozedUntil', Date.now() + NUDGE_SNOOZE_AFTER_OFF_MS);
          })
          .finally(() => setBusy(null));
      },
    });
  };

  const footer = manage
    ? 'Backups are saved a minute after you make changes and when you leave the app. The newest 5 are kept, plus one up to a month older. Restore any of them under Restore with your backup password.'
    : 'Backs up your vault to a folder you choose, with no fingerprint prompt each time, so a lost or reset phone doesn’t lose your secrets. Secret Vault itself never uses the internet; if you pick a cloud-synced folder, that app does the syncing.';

  return (
    <>
      {status.lastError && manage ? (
        <Callout
          tone="danger"
          title={`Backup failed: ${status.lastError}`}
          body="Your latest changes aren’t backed up yet."
          actionLabel="Back up now"
          onAction={() => void runNow()}
          style={styles.callout}
        />
      ) : null}

      {manage && reminder.due ? (
        <Callout
          icon="key-outline"
          title="Do you still remember your backup password?"
          body="Secret Vault can’t recover it. A quick check now is better than finding out after a lost phone."
          actionLabel="Check it now"
          onAction={() => {
            if (!checkOpen) toggleCheck();
          }}
          onDismiss={reminder.snooze}
          style={styles.callout}
        />
      ) : null}

      <Section title="Automatic backups" footer={footer}>
        <ListRow
          icon={manage ? 'shield-checkmark-outline' : 'cloud-offline-outline'}
          title="Automatic backups"
          subtitle={autoBackupSummary(status)}
          subtitleLines={3}
          switchValue={status.enabled}
          onSwitchChange={toggle}
          disabled={!!busy}
        />
        {manage ? (
          <ListRow
            icon="save-outline"
            title={busy === 'run' || status.running ? 'Backing up…' : 'Back up now'}
            onPress={() => void runNow()}
            disabled={!!busy || status.running}
          />
        ) : null}
        {(
          <ListRow
            icon="folder-open-outline"
            title={
              status.hasFolder
                ? manage
                  ? 'Change folder'
                  : (status.folderLabel ?? 'Backup folder')
                : 'Choose backup folder'
            }
            subtitle={
              status.hasFolder
                ? manage
                  ? (status.folderLabel ?? undefined)
                  : 'Tap to choose a different folder'
                : 'Pick a folder on this phone or in your cloud storage app'
            }
            onPress={() => void chooseFolder()}
            disabled={!!busy}
          />
        )}
        {manage ? (
          <ListRow
            icon="checkmark-circle-outline"
            title="Check backup password"
            subtitle="Make sure you still remember it"
            chevron={false}
            trailing={<ExpandChevron open={checkOpen} />}
            accessibilityHint={checkOpen ? 'Hides the check form' : 'Shows the check form'}
            onPress={toggleCheck}
            disabled={!!busy || checking}
          />
        ) : null}
        {manage ? (
          <ListRow
            icon="key-outline"
            title="Change backup password"
            subtitle="Only new backups use it; older files keep their old password"
            chevron={false}
            trailing={<ExpandChevron open={formOpen} />}
            accessibilityHint={formOpen ? 'Hides the password form' : 'Shows the password form'}
            onPress={() => setFormOpen(!formOpen)}
            disabled={!!busy}
          />
        ) : (
          <ListRow
            icon="lock-closed-outline"
            title="Set up automatic backups"
            subtitle="Choose a backup password"
            chevron={false}
            trailing={<ExpandChevron open={formOpen} />}
            accessibilityHint={formOpen ? 'Hides the password form' : 'Shows the password form'}
            onPress={() => setFormOpen(!formOpen)}
            disabled={!!busy}
          />
        )}
      </Section>

      {manage && checkOpen ? (
        <Section footer="Nothing is stored or changed. This only compares what you type with the key on this phone.">
          <View style={styles.form}>
            <TextField
              label="Backup password"
              value={checkPw}
              onChangeText={(v) => {
                setCheckPw(v);
                setCheckResult(null);
              }}
              secureToggle
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              editable={!checking}
              returnKeyType="done"
              onSubmitEditing={() => void runCheck()}
              accessibilityLabel="Backup password to check"
            />
            {checkResult ? (
              <View accessibilityLiveRegion="polite">
                <Callout
                  tone={checkResult === 'match' ? 'success' : checkResult === 'no-match' ? 'warning' : 'danger'}
                  title={
                    checkResult === 'match'
                      ? 'Correct'
                      : checkResult === 'no-match'
                        ? 'That’s not the password your backups use'
                        : 'Couldn’t check right now'
                  }
                  body={
                    checkResult === 'no-match'
                      ? 'Try again. If you can’t remember it, change the backup password so new backups use one you know.'
                      : checkResult === 'unavailable'
                        ? 'The backup key couldn’t be read. Try again, or set the backup password again.'
                        : undefined
                  }
                />
              </View>
            ) : null}
            <Button
              title={checking ? 'Checking…' : 'Check password'}
              icon="checkmark-outline"
              variant="secondary"
              onPress={() => void runCheck()}
              disabled={!checkPw || checking}
              loading={checking}
              fullWidth
            />
          </View>
        </Section>
      ) : null}

      {showPasswordForm ? (
        <Section
          footer="You’ll confirm with your fingerprint, face or screen lock once. The password itself isn’t stored; only a key made from it is kept on this phone."
        >
          <View style={styles.form}>
            <Callout
              tone="warning"
              title="Keep this password safe"
              body="Anyone with a backup file and this password can read every secret. If you forget it, Secret Vault can’t recover your backups. Backups are written without a fingerprint prompt, and their key stays on this phone."
            />
            <TextField
              label={changingPassword ? 'New backup password' : 'Backup password'}
              value={pw}
              onChangeText={setPw}
              onBlur={onPwBlur}
              secureToggle
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              editable={!busy}
              returnKeyType="next"
              onSubmitEditing={() => confirmRef.current?.focus()}
              error={pwError}
              helper={`At least ${MIN_BACKUP_PASSWORD_LENGTH} characters. A long passphrase is easiest to remember.`}
            />
            <StrengthMeter password={pw} />
            <TextField
              ref={confirmRef}
              label="Confirm password"
              value={confirm}
              onChangeText={setConfirm}
              secureToggle
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              textContentType="none"
              importantForAutofill="no"
              editable={!busy}
              returnKeyType="done"
              onSubmitEditing={() => void submitPassword()}
              error={confirmError}
            />
            <Button
              title={
                busy === 'setup' || busy === 'run'
                  ? 'Setting up…'
                  : changingPassword
                    ? 'Save new password'
                    : folderStep
                      ? 'Choose folder and turn on'
                      : 'Turn on automatic backups'
              }
              icon="lock-closed-outline"
              onPress={() => void submitPassword()}
              disabled={!canSubmit}
              loading={busy === 'setup' || busy === 'run'}
              size="lg"
              fullWidth
            />
            {busy === 'setup' ? (
              <Text style={styles.muted} accessibilityLiveRegion="polite">
                Securing your backup key… this takes a few seconds.
              </Text>
            ) : null}
          </View>
        </Section>
      ) : null}
    </>
  );
};

export default AutoBackupSection;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  callout: { marginBottom: layout.sectionGap },
  form: { gap: 14, padding: 16 },
  muted: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center' },
}));
