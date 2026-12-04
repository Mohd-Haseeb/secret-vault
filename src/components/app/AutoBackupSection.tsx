import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef, useState } from 'react';
import { Alert, Text, TextInput, View } from 'react-native';
import { setUiNumber } from '../../storage/uiPrefs';
import { layout } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { autoBackupSummary } from '../../vault/autoBackupText';
import { useVaultActions, useVaultState } from '../../vault/VaultProvider';
import { Button, Callout, haptics, ListRow, Section, TextField } from '../ui';
import { animateNextLayout } from '../ui/motion';
import StrengthMeter from './StrengthMeter';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../../backup/constants';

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
};

/** "Automatic backups" on the Backup screen: status, setup flow and management. */
const AutoBackupSection: React.FC<Props> = ({ formOpen, onFormOpenChange }) => {
  const styles = useStyles();
  const status = useVaultState((s) => s.autoBackup);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const {
    chooseAutoBackupFolder,
    setAutoBackupPassword,
    setAutoBackupEnabled,
    runAutoBackupNow,
  } = useVaultActions();
  const confirmRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [pw, setPw] = useState('');
  const [pwBlurred, setPwBlurred] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState<'folder' | 'setup' | 'run' | null>(null);

  const isFirstLockRender = useRef(true);
  useEffect(() => {
    if (isFirstLockRender.current) {
      isFirstLockRender.current = false;
      return;
    }
    setPw('');
    setConfirm('');
    setPwBlurred(false);
  }, [lockVersion]);

  const manage = status.enabled && status.configured;
  const showPasswordForm = formOpen;
  const changingPassword = manage && formOpen;
  const folderStep = !status.hasFolder; // Android needs a pick; iOS resolves immediately.

  const tooShort = pw.length > 0 && pw.length < MIN_BACKUP_PASSWORD_LENGTH;
  const pwError =
    tooShort && (pwBlurred || confirm.length > 0) ? `Use at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.` : null;
  const confirmError =
    confirm.length > 0 && confirm !== pw && (confirm.length >= pw.length || !pw.startsWith(confirm))
      ? 'Passwords don’t match.'
      : null;
  const canSubmit = pw.length >= MIN_BACKUP_PASSWORD_LENGTH && pw === confirm && !busy;

  const resetForm = () => {
    setPw('');
    setConfirm('');
    setPwBlurred(false);
  };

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
    if (next) {
      void setAutoBackupEnabled(true);
      if (!status.configured && !formOpen) setFormOpen(true);
      return;
    }
    Alert.alert(
      'Turn off backups?',
      'Secret Vault will stop backing up and delete the backup key from this phone. Files already in your backup folder stay and still open with your backup password. Without backups, losing this phone means losing your vault.',
      [
        { text: 'Keep on', style: 'cancel' },
        {
          text: 'Turn off',
          style: 'destructive',
          onPress: () => {
            resetForm();
            onFormOpenChange(false);
            void setAutoBackupEnabled(false).then(() => {
              // Someone who turned backups off on purpose shouldn't be nagged for a year.
              void setUiNumber('backupNudgeSnoozedUntil', Date.now() + NUDGE_SNOOZE_AFTER_OFF_MS);
            });
          },
        },
      ],
    );
  };

  const footer = manage
    ? 'Backups are saved a minute after you make changes and when you leave the app. The newest 5 are kept. Restore any of them under Restore with your backup password.'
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
              onBlur={() => setPwBlurred(true)}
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
