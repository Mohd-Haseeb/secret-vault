import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import Constants from 'expo-constants';
import React, { useCallback, useState } from 'react';
import { Platform, ScrollView, Share, StyleSheet } from 'react-native';
import AutofillExclusionsSection from '../components/settings/AutofillExclusionsSection';
import AutofillSettings from '../components/settings/AutofillSettings';
import OptionPickerRow, { PickerOption } from '../components/settings/OptionPickerRow';
import ReminderSettings from '../components/settings/ReminderSettings';
import { haptics, ListRow, Section, useConfirm } from '../components/ui';
import { buildDiagnosticReport, clearDiagnostics, diagnosticContext, getDiagnostics } from '../diagnostics';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { AppearancePreference, useAppearance, useTheme } from '../theming';
import { ClipboardTimeoutOption, LockTimeoutOption } from '../types';
import { autoBackupSummary } from '../vault/autoBackupText';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'Settings'>;

const lockOptions: PickerOption<LockTimeoutOption>[] = [
  { value: 'immediate', label: 'Immediately', description: 'Locks as soon as you leave the app' },
  { value: '15s', label: '15 seconds', description: 'After 15 seconds away' },
  { value: '30s', label: '30 seconds', description: 'After 30 seconds away' },
  { value: '60s', label: '1 minute', description: 'After 1 minute away' },
];

const clipboardOptions: PickerOption<ClipboardTimeoutOption>[] = [
  { value: '15s', label: '15 seconds' },
  { value: '45s', label: '45 seconds' },
  { value: '90s', label: '90 seconds' },
];

const appearanceOptions: PickerOption<AppearancePreference>[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

const screenshotFooter =
  Platform.OS === 'android'
    ? 'Blocking screenshots also hides Secret Vault’s preview in Recents. Works in the installed app, not in Expo Go.'
    : 'Blocks screenshots and screen recordings in the installed app, not in Expo Go.';

const appVersion = Constants.expoConfig?.version ?? null;
/** iOS builds share a version, so the build number tells which code is installed. */
const iosBuild = Platform.OS === 'ios' ? Constants.expoConfig?.ios?.buildNumber : undefined;

const SettingsScreen: React.FC<Props> = ({ navigation }) => {
  const { colors } = useTheme();
  const { preference, setPreference, wallpaperAvailable, wallpaperColors, setWallpaperColors } =
    useAppearance();
  const { updateSettings, refreshAutofillStatus, lockNow } = useVaultActions();
  const confirm = useConfirm();
  const settings = useVaultState((s) => s.settings);
  const autoBackup = useVaultState((s) => s.autoBackup);
  const trashedCount = useVaultState((s) => (s.trashedEntries ?? []).length);
  const supportsRuntimeDeviceAuth = useVaultState((s) => s.supportsRuntimeDeviceAuth);
  const vaultGate = useVaultState((s) => s.vaultGate);
  const [errorCount, setErrorCount] = useState<number | null>(null);

  const refreshErrorCount = useCallback(() => {
    void getDiagnostics().then((events) => setErrorCount(events.length));
  }, []);

  // The provider also refreshes on return to the foreground; this covers
  // navigating back to Settings within the app.
  useFocusEffect(
    useCallback(() => {
      void refreshAutofillStatus();
      refreshErrorCount();
    }, [refreshAutofillStatus, refreshErrorCount]),
  );

  // Local error log (src/diagnostics): shared only through the share sheet, never sent by the app.
  const shareDiagnostics = useCallback(async () => {
    const events = await getDiagnostics();
    confirm({
      title: 'Share diagnostic report?',
      message:
        'It lists recent app errors with the app version and phone model, to help fix problems. ' +
        'It never includes your entries, usernames, passwords, codes or websites. You choose who gets it.',
      confirmText: 'Share',
      onConfirm: () => {
        void (async () => {
          const report = buildDiagnosticReport(events, diagnosticContext());
          try {
            await Share.share({ title: 'Secret Vault diagnostic report', message: report });
          } catch {
            haptics.warning();
          }
        })();
      },
    });
  }, [confirm]);

  const clearReport = useCallback(() => {
    confirm({
      title: 'Clear diagnostic report?',
      message: 'The recorded app errors are deleted from this phone.',
      confirmText: 'Clear',
      destructive: true,
      onConfirm: () => {
        void clearDiagnostics().then(() => {
          haptics.success();
          refreshErrorCount();
        });
      },
    });
  }, [confirm, refreshErrorCount]);

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <AutofillSettings />
      <AutofillExclusionsSection />

      <Section title="Security" footer={screenshotFooter}>
        {supportsRuntimeDeviceAuth ? (
          <ListRow
            icon="lock-closed-outline"
            title="Lock now"
            subtitle="Close the vault until you unlock it again"
            chevron={false}
            onPress={() => {
              haptics.light();
              lockNow();
            }}
          />
        ) : null}
        <ListRow
          icon="key-outline"
          title="Vault password"
          value={vaultGate.password === 'off' ? 'Off' : 'On'}
          subtitle={
            vaultGate.password === 'off'
              ? 'Right now, anyone who knows your phone’s PIN can open the vault.'
              : 'Your phone’s PIN can’t open the vault.'
          }
          subtitleLines={2}
          onPress={() => navigation.navigate('VaultPassword')}
        />
        <OptionPickerRow
          icon="timer-outline"
          title="Lock after"
          sheetTitle="Lock Secret Vault"
          sheetSubtitle="How long after you leave the app it locks again."
          options={lockOptions}
          value={settings.lockTimeout}
          onChange={(value) => void updateSettings({ lockTimeout: value })}
        />
        <ListRow
          icon="finger-print-outline"
          title="Require authentication to reveal"
          subtitle={
            supportsRuntimeDeviceAuth
              ? vaultGate.password === 'off'
                ? 'Ask for your fingerprint, face or screen lock before showing, copying, editing or deleting a secret.'
                : 'Ask for your fingerprint, face or vault password before showing, copying, editing or deleting a secret.'
              : 'Set up a screen lock or biometrics on this device to use this.'
          }
          subtitleLines={3}
          switchValue={settings.requireAuthOnReveal}
          onSwitchChange={(value) => void updateSettings({ requireAuthOnReveal: value })}
          disabled={!supportsRuntimeDeviceAuth}
        />
        <ListRow
          icon="eye-off-outline"
          title="Block screenshots"
          subtitle="Prevents screenshots and screen recordings of the app."
          switchValue={settings.blockScreenshots}
          onSwitchChange={(value) => void updateSettings({ blockScreenshots: value })}
        />
      </Section>

      <ReminderSettings />

      <Section title="Appearance" footer="System follows your phone’s light or dark setting.">
        <OptionPickerRow
          icon="contrast-outline"
          title="Theme"
          sheetTitle="Theme"
          options={appearanceOptions}
          value={preference}
          onChange={setPreference}
        />
        {wallpaperAvailable ? (
          <ListRow
            icon="color-palette-outline"
            title="Use wallpaper colours"
            subtitle="Colours that match your wallpaper. Turn off for Secret Vault’s own."
            switchValue={wallpaperColors}
            onSwitchChange={setWallpaperColors}
          />
        ) : null}
      </Section>

      <Section
        title="Clipboard"
        footer="Copied passwords and codes are removed from the clipboard after this time."
      >
        <OptionPickerRow
          icon="clipboard-outline"
          title="Clear copied items after"
          sheetSubtitle="Secret Vault clears what it copied, so it doesn’t linger."
          options={clipboardOptions}
          value={settings.clipboardTimeout}
          onChange={(value) => void updateSettings({ clipboardTimeout: value })}
        />
      </Section>

      <Section
        title="Data"
        footer={
          autoBackup.enabled && autoBackup.configured
            ? 'If this device is lost or reset, restore from the newest file in your backup folder with your backup password.'
            : 'Automatic backups are off. If this device is lost, reset or the app is removed, your vault goes with it unless you’ve exported a backup.'
        }
      >
        <ListRow
          icon="archive-outline"
          title="Backup & restore"
          subtitle={`Automatic backups: ${autoBackupSummary(autoBackup)}`}
          subtitleLines={3}
          onPress={() => navigation.navigate('Backup')}
        />
        <ListRow
          icon="phone-portrait-outline"
          title="Move to a new phone"
          subtitle="Send your vault to another phone, or receive it"
          onPress={() => navigation.navigate('MovePhone')}
        />
        <ListRow
          icon="document-text-outline"
          title="Emergency sheet"
          subtitle="A printable page on how to get your vault back"
          onPress={() => navigation.navigate('EmergencySheet')}
        />
        <ListRow
          icon="download-outline"
          title="Import from another app"
          subtitle="Chrome, Bitwarden, 1Password, Google Authenticator and more"
          onPress={() => navigation.navigate('Import')}
        />
        <ListRow
          icon="pulse-outline"
          title="Password health"
          subtitle="Find weak, reused and old passwords"
          onPress={() => navigation.navigate('PasswordHealth')}
        />
        <ListRow
          icon="sparkles-outline"
          title="Password generator"
          subtitle="Create one to copy, e.g. when signing up in another app"
          onPress={() => navigation.navigate('PasswordGenerator')}
        />
        <ListRow
          icon="trash-outline"
          title="Recently deleted"
          value={trashedCount > 0 ? String(trashedCount) : undefined}
          subtitle="Restore or permanently delete removed items"
          onPress={() => navigation.navigate('Trash')}
        />
      </Section>

      <Section
        title="About"
        footer="No account, no cloud, no tracking. Your vault never leaves this device unless you export a backup. Error reports stay on this phone unless you share one."
      >
        <ListRow
          icon="shield-checkmark-outline"
          iconColor={colors.success}
          title="Secret Vault"
          value={appVersion ? `Version ${appVersion}${iosBuild ? ` (${iosBuild})` : ''}` : undefined}
        />
        <ListRow
          icon="hand-right-outline"
          title="Show welcome again"
          subtitle="Go through the setup steps again"
          onPress={() => navigation.navigate('Onboarding')}
        />
        <ListRow
          icon="bug-outline"
          title="Share report"
          subtitle={
            errorCount === null
              ? 'Recent app errors, to help fix problems'
              : errorCount === 0
                ? 'No errors recorded'
                : `${errorCount} recent ${errorCount === 1 ? 'error' : 'errors'} recorded`
          }
          onPress={() => void shareDiagnostics()}
        />
        {errorCount ? (
          <ListRow
            icon="trash-outline"
            title="Clear diagnostic report"
            subtitle="Delete the recorded errors from this phone"
            chevron={false}
            onPress={clearReport}
          />
        ) : null}
      </Section>
    </ScrollView>
  );
};

export default SettingsScreen;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
  },
});
