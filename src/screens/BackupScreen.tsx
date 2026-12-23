import { useFocusEffect } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import { canSaveCopy, hasNativeArgon2id, saveCopy } from '../../modules/vault-autofill';
import type { BackupVerifyResult } from '../backup/verify';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../backup/constants';
import AutoBackupSection, { ExpandChevron } from '../components/app/AutoBackupSection';
import FadeIn from '../components/app/FadeIn';
import StrengthMeter from '../components/app/StrengthMeter';
import { useBackupPasswordForm } from '../components/app/useBackupPasswordForm';
import {
  Button,
  Callout,
  haptics,
  ListRow,
  Section,
  SegmentedControl,
  TextField,
} from '../components/ui';
import { animateNextLayout } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles } from '../theming';
import { BackupImportResult } from '../types';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'Backup'>;

/** Which collapsible form is open; at most one, so one primary button shows at a time. */
type OpenForm = 'auto' | 'export' | null;
type BackupKdf = 'pbkdf2' | 'argon2id';
const BACKUP_MIME = 'application/octet-stream';
type VerifySuccessExtras = { version?: number; kdf?: string };

const KDF_OPTIONS: { value: BackupKdf; label: string }[] = [
  { value: 'pbkdf2', label: 'Standard (PBKDF2)' },
  { value: 'argon2id', label: 'Stronger (Argon2id)' },
];

function verifyFailureTitle(reason: Exclude<BackupVerifyResult, { ok: true }>['reason']): string {
  switch (reason) {
    case 'wrong-password':
      return 'Wrong password, or the file is damaged';
    case 'unsupported-version':
      return 'Made by a newer version of Secret Vault';
    case 'damaged':
      return 'The file opened but its contents are damaged';
    case 'empty-file':
      return 'This file is empty, so it never finished copying';
    case 'incomplete-file':
      return 'Part of this file is missing, so it never finished copying';
    case 'cannot-open':
      return 'This phone couldn’t open the file';
    default:
      return 'That isn’t a Secret Vault backup';
  }
}

function formatBackupDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function verifySuccessBody(
  verified: Extract<BackupVerifyResult, { ok: true }> & VerifySuccessExtras,
): string {
  const date = formatBackupDate(verified.exportedAt);
  const kdfLabel =
    verified.kdf === 'argon2id'
      ? 'Argon2id'
      : verified.kdf === 'pbkdf2'
        ? 'PBKDF2'
        : verified.kdf;
  const formatMeta = [
    verified.version !== undefined ? `v${verified.version}` : null,
    kdfLabel ?? null,
  ]
    .filter(Boolean)
    .join(', ');
  const files = verified.fileCount
    ? ` and ${verified.fileCount} attached ${verified.fileCount === 1 ? 'file' : 'files'}`
    : '';
  return `${verified.entryCount} ${verified.entryCount === 1 ? 'entry' : 'entries'}${files}${
    date ? `, made ${date}` : ''
  }${formatMeta ? ` (${formatMeta})` : ''}. Nothing was restored.`;
}

function verifyFailureBody(
  failed: Exclude<BackupVerifyResult, { ok: true }>,
): string | undefined {
  if (failed.reason === 'empty-file' || failed.reason === 'incomplete-file') {
    return 'Your password isn’t the problem. Try another copy of the backup if you have one.';
  }
  if (failed.reason === 'cannot-open') return 'Your password may still be right. Try again.';
  const { damagedEntries: entries = 0, damagedFiles: files = 0 } = failed;
  const parts = [
    entries > 0
      ? `${entries} ${entries === 1 ? 'entry is' : 'entries are'} damaged and will be left out.`
      : null,
    files > 0
      ? `${files} attached ${files === 1 ? 'file is' : 'files are'} missing or damaged.`
      : null,
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  return `${parts.join(' ')} The rest can still be restored.`;
}

/** Android has a save dialog; on iOS the share sheet has Save to Files. */
type ExportTo = 'save' | 'share';

const BackupScreen: React.FC<Props> = ({ navigation, route }) => {
  const styles = useStyles();
  const {
    exportBackup,
    importBackup,
    verifyBackupFile,
    discardExportedBackup,
    noteLeavingApp,
    showStatusMessage,
    scanOrphanedSecrets,
    recoverOrphanedSecrets,
    openBrowserChangesFile,
  } = useVaultActions();
  const headerHeight = useHeaderHeight();
  const restoreFirst = route.params?.section === 'restore';
  const entryCount = useVaultState((s) => s.entries.length);
  const loadError = useVaultState((s) => s.loadError);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [openForm, setOpenForm] = useState<OpenForm>(null);
  const setAutoFormOpen = useCallback(
    (open: boolean) => setOpenForm((current) => (open ? 'auto' : current === 'auto' ? null : current)),
    [],
  );
  const confirmRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const form = useBackupPasswordForm();
  const { pw, confirm, setPw, setConfirm, clear: clearExportForm } = form;
  const [kdf, setKdf] = useState<BackupKdf>('pbkdf2');
  // Argon2id exports only with a native implementation: the JS fallback takes minutes on
  // Hermes. Restoring and checking v2 files works either way.
  const [argon2Available] = useState(hasNativeArgon2id);
  const [canSave] = useState(canSaveCopy);
  const [exportingTo, setExportingTo] = useState<ExportTo | null>(null);
  const exporting = exportingTo !== null;
  const [file, setFile] = useState<{ uri: string; name: string } | null>(null);
  const [importPw, setImportPw] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFailed, setImportFailed] = useState(false);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<BackupVerifyResult | null>(null);
  /** A backup password exists (automatic backups, or an export just made): offer the sheet for it. */
  const hasAutoPassword = useVaultState((s) => !!s.autoBackup?.hasPassword);
  const [exported, setExported] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);
  const [recoveringOrphans, setRecoveringOrphans] = useState(false);
  const lockVersion = useVaultState((s) => s.lockVersion);

  useFocusEffect(
    useCallback(() => {
      if (sessionLocked || loadError) return undefined;
      let cancelled = false;
      void scanOrphanedSecrets().then((count) => {
        if (!cancelled) setOrphanCount(typeof count === 'number' && count > 0 ? count : 0);
      });
      return () => {
        cancelled = true;
      };
    }, [scanOrphanedSecrets, sessionLocked, loadError]),
  );

  // Typed backup passwords don't survive a lock (the eye toggle could show them after).
  const isFirstLockRender = useRef(true);
  useEffect(() => {
    if (isFirstLockRender.current) {
      isFirstLockRender.current = false;
      return;
    }
    setImportPw('');
    setKdf('pbkdf2');
  }, [lockVersion]);
  const busy = exporting || importing || verifying || recoveringOrphans;

  useEffect(
    () =>
      navigation.addListener('blur', () => {
        clearExportForm();
        setImportPw('');
      }),
    [navigation, clearExportForm],
  );

  const pickedUri = useRef<string | null>(null);
  const discardPicked = useCallback(() => {
    const uri = pickedUri.current;
    pickedUri.current = null;
    if (uri) void discardExportedBackup(uri);
  }, [discardExportedBackup]);
  useEffect(() => discardPicked, [discardPicked]);

  const { pwError, confirmError } = form;
  const canExport = form.valid && !busy;

  const handleRecoverOrphans = async () => {
    if (busy) return;
    setRecoveringOrphans(true);
    try {
      const recovered = await recoverOrphanedSecrets();
      if (typeof recovered === 'number' && recovered > 0) {
        haptics.success();
        const remaining = await scanOrphanedSecrets();
        setOrphanCount(typeof remaining === 'number' && remaining > 0 ? remaining : 0);
      }
    } finally {
      setRecoveringOrphans(false);
    }
  };

  const shareExport = async (uri: string): Promise<boolean> => {
    let shared = false;
    try {
      if (await Sharing.isAvailableAsync()) {
        noteLeavingApp();
        await Sharing.shareAsync(uri, {
          mimeType: BACKUP_MIME,
          UTI: 'public.data',
          dialogTitle: 'Save Secret Vault backup',
        });
        shared = true;
      }
    } catch {
      // Told below.
    }
    // Not right away: the app that was picked may still be reading it.
    await discardExportedBackup(uri, shared ? { afterSharing: true } : undefined);
    if (!shared) {
      haptics.warning();
      showStatusMessage({ tone: 'error', text: 'The backup couldn’t be shared. Try again.' });
    } else if (Platform.OS === 'ios') {
      // iOS reports a closed share sheet and a saved file the same way.
      showStatusMessage({
        tone: 'info',
        text: 'Make sure the backup was saved. If you closed the sheet without picking a place, export it again.',
      });
    }
    return shared;
  };

  /** True once the file is somewhere the user picked. The app checks what it wrote there. */
  const saveExport = async (uri: string): Promise<boolean> => {
    noteLeavingApp();
    const name = decodeURIComponent(uri.slice(uri.lastIndexOf('/') + 1));
    const saved = await saveCopy(uri, name, BACKUP_MIME);
    if (saved === 'unsupported') return shareExport(uri);
    await discardExportedBackup(uri);
    switch (saved) {
      case 'saved':
        showStatusMessage({ tone: 'success', text: 'Backup saved and checked.' });
        return true;
      case 'unverified':
        showStatusMessage({
          tone: 'info',
          text: 'Backup saved, but it couldn’t be checked. Open it under Restore and check the file.',
        });
        return true;
      case 'cancelled':
        showStatusMessage({ tone: 'info', text: 'The backup wasn’t saved.' });
        return false;
      default:
        haptics.warning();
        showStatusMessage({
          tone: 'error',
          text: 'The backup couldn’t be saved there. Check the free space or pick another place.',
        });
        return false;
    }
  };

  const doExport = async (to: ExportTo) => {
    if (!canExport) return;
    setExportingTo(to);
    let done = false;
    try {
      const uri = kdf === 'argon2id' ? await exportBackup(pw, { kdf }) : await exportBackup(pw);
      if (uri) done = to === 'save' ? await saveExport(uri) : await shareExport(uri);
      if (done) {
        haptics.success();
        setExported(true);
        clearExportForm();
        setKdf('pbkdf2');
      }
    } finally {
      setExportingTo(null);
      if (done) setOpenForm((current) => (current === 'export' ? null : current));
    }
  };

  const toggleExport = () => {
    animateNextLayout('expand');
    clearExportForm();
    setKdf('pbkdf2');
    setOpenForm((current) => (current === 'export' ? null : 'export'));
  };

  const picking = useRef(false);
  const pick = async () => {
    if (picking.current || busy) return;
    picking.current = true;
    try {
      noteLeavingApp();
      const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (!res.canceled && res.assets[0]) {
        discardPicked();
        pickedUri.current = res.assets[0].uri;
        setFile({ uri: res.assets[0].uri, name: res.assets[0].name });
        setResult(null);
        setVerified(null);
        setImportFailed(false);
      }
    } catch {
      haptics.warning();
    } finally {
      picking.current = false;
    }
  };

  /** A changes file from Secret Vault for Chrome, picked by hand (e.g. iOS, or no shared folder). */
  const pickChanges = async () => {
    if (picking.current || busy) return;
    picking.current = true;
    try {
      noteLeavingApp();
      const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      if (!res.canceled && res.assets[0] && (await openBrowserChangesFile(res.assets[0].uri))) {
        navigation.navigate('BrowserChanges');
      }
    } catch {
      haptics.warning();
    } finally {
      picking.current = false;
    }
  };

  const doImport = async () => {
    if (!file || !importPw || busy) return;
    setImporting(true);
    setImportFailed(false);
    try {
      const r = await importBackup(file.uri, importPw);
      if (r) {
        haptics.success();
        discardPicked();
        setResult(r);
        setFile(null);
        setImportPw('');
      } else {
        haptics.warning();
        setImportFailed(true);
      }
    } finally {
      setImporting(false);
    }
  };

  const doVerify = async () => {
    if (!file || !importPw || busy) return;
    setVerifying(true);
    setVerified(null);
    setImportFailed(false);
    try {
      const r = await verifyBackupFile(file.uri, importPw);
      if (r.ok) haptics.success();
      else haptics.warning();
      setVerified(r);
    } finally {
      setVerifying(false);
    }
  };

  const summary = result
    ? [
        `Imported ${result.imported} ${result.imported === 1 ? 'entry' : 'entries'}`,
        `skipped ${result.skippedExisting} already in the vault`,
        `renamed ${result.renamed}`,
      ].join(', ') +
      '.' +
      (result.entriesDamaged
        ? ` ${result.entriesDamaged} damaged ${result.entriesDamaged === 1 ? 'entry' : 'entries'} left out, so keep other copies of your backup.`
        : '')
    : null;

  const orphanCallout =
    orphanCount > 0 ? (
      <Callout
        key="orphans"
        tone="info"
        title={`Found ${orphanCount} unindexed ${orphanCount === 1 ? 'secret' : 'secrets'} from an earlier repair`}
        body="These secrets are still stored on this device and can be added back to your vault."
        actionLabel={recoveringOrphans ? 'Recovering…' : 'Recover entries'}
        onAction={() => void handleRecoverOrphans()}
        style={styles.callout}
      />
    ) : null;

  const exportSection = (
    <Section
      key="export"
      title="Manual export"
      footer={
        openForm === 'export'
          ? 'You’ll confirm with your fingerprint, face or screen lock, then choose where to save the file. Secret Vault never uploads it.'
          : undefined
      }
    >
      <ListRow
        icon="share-outline"
        title="Export a backup file"
        subtitle={
          entryCount === 0
            ? 'Your vault is empty, so there’s nothing to export yet.'
            : 'One encrypted file you save or send yourself'
        }
        subtitleLines={3}
        chevron={false}
        trailing={entryCount === 0 ? undefined : <ExpandChevron open={openForm === 'export'} />}
        accessibilityHint={openForm === 'export' ? 'Hides the export form' : 'Shows the export form'}
        onPress={toggleExport}
        disabled={busy || entryCount === 0}
      />
      {openForm === 'export' && entryCount > 0 ? (
        <View style={styles.form}>
          <Callout
            tone="warning"
            title="A backup holds every secret"
            body="Anyone with this file and its password can read every secret in your vault, including 2FA keys and password history. Keep both safe. Secret Vault can’t recover a forgotten backup password."
          />
          {argon2Available ? (
            <View style={styles.kdfBox}>
              <Text style={styles.fieldLabel}>Key derivation</Text>
              <SegmentedControl
                options={KDF_OPTIONS}
                value={kdf}
                onChange={setKdf}
                accessibilityLabel="Key derivation"
              />
              <Text style={styles.kdfHelper}>
                {kdf === 'argon2id'
                  ? 'Argon2id (v2 backup) gives stronger protection against guessing attacks.'
                  : 'PBKDF2 (v1 backup) works with all versions of Secret Vault.'}
              </Text>
            </View>
          ) : null}
          <TextField
            label="Backup password"
            value={pw}
            onChangeText={setPw}
            onBlur={form.onPwBlur}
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
            onSubmitEditing={() => void doExport(canSave ? 'save' : 'share')}
            error={confirmError}
          />
          {canSave ? (
            <>
              <Button
                title={exportingTo === 'save' ? 'Encrypting…' : 'Save to phone'}
                icon="download-outline"
                onPress={() => void doExport('save')}
                disabled={!canExport}
                loading={exportingTo === 'save'}
                size="lg"
                fullWidth
              />
              <Button
                title={exportingTo === 'share' ? 'Encrypting…' : 'Send to another app'}
                icon="share-outline"
                variant="secondary"
                onPress={() => void doExport('share')}
                disabled={!canExport}
                loading={exportingTo === 'share'}
                fullWidth
              />
            </>
          ) : (
            <Button
              title={exporting ? 'Encrypting…' : 'Export encrypted backup'}
              icon="lock-closed-outline"
              onPress={() => void doExport('share')}
              disabled={!canExport}
              loading={exporting}
              size="lg"
              fullWidth
            />
          )}
          {exporting ? (
            <FadeIn>
              <Text style={styles.muted} accessibilityLiveRegion="polite">
                Encrypting… this takes a few seconds.
              </Text>
            </FadeIn>
          ) : null}
        </View>
      ) : null}
    </Section>
  );

  const restoreSection = (
    <Section
      key="restore"
      title="Restore"
      footer="Entries already in your vault stay as they are. Restored entries whose name is taken are renamed."
    >
      <ListRow
        icon="document-outline"
        title={file ? file.name : 'Choose backup file'}
        subtitle={file ? 'Tap to choose a different file' : 'A .svbackup file exported from Secret Vault'}
        onPress={() => void pick()}
        disabled={busy}
      />
      {file ? (
        <View style={styles.form}>
          <TextField
            label="Backup password"
            value={importPw}
            onChangeText={(v) => {
              setImportPw(v);
              setImportFailed(false);
              setVerified(null);
            }}
            secureToggle
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            textContentType="none"
            importantForAutofill="no"
            editable={!busy}
            returnKeyType="done"
            onSubmitEditing={() => void doImport()}
            accessibilityLabel="Password for the backup file"
            error={
              importFailed
                ? 'This file couldn’t be restored. If you’re sure of the password, check the file below to see what’s wrong.'
                : null
            }
          />
          <Button
            title={importing ? 'Decrypting…' : 'Restore'}
            icon="refresh-outline"
            variant={openForm === null ? 'primary' : 'secondary'}
            onPress={() => void doImport()}
            disabled={!importPw || busy}
            loading={importing}
            size={openForm === null ? 'lg' : 'md'}
            fullWidth
          />
          <Button
            title={verifying ? 'Checking…' : 'Check file without restoring'}
            icon="checkmark-circle-outline"
            variant="secondary"
            onPress={() => void doVerify()}
            disabled={!importPw || busy}
            loading={verifying}
            fullWidth
          />
          {!argon2Available && (importing || verifying) ? (
            <Text style={styles.muted} accessibilityLiveRegion="polite">
              A backup made with “Stronger (Argon2id)” can take several minutes on this phone. Keep the
              app open.
            </Text>
          ) : null}
          {verified ? (
            <View accessibilityLiveRegion="polite">
              <Callout
                tone={verified.ok ? 'success' : 'warning'}
                title={verified.ok ? 'Backup is readable' : verifyFailureTitle(verified.reason)}
                body={
                  verified.ok ? verifySuccessBody(verified) : verifyFailureBody(verified)
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}
      <ListRow
        icon="sync-outline"
        title="Apply changes from Chrome"
        subtitle="A .svchanges file saved by Secret Vault for Chrome"
        onPress={() => void pickChanges()}
        disabled={busy}
      />
    </Section>
  );

  const resultCallout = summary ? (
    <View
      key="result"
      style={styles.result}
      onLayout={(e) => {
        const y = e.nativeEvent.layout.y;
        scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
      }}
    >
      <FadeIn rise>
        <View accessibilityLiveRegion="polite">
          <Callout
            tone={result?.entriesDamaged ? 'warning' : 'success'}
            title={result?.entriesDamaged ? 'Restored, with entries missing' : 'Restore complete'}
            body={summary}
            actionLabel="Go to vault"
            onAction={() => navigation.popTo('VaultList')}
          />
        </View>
      </FadeIn>
    </View>
  ) : null;

  const autoSection = (
    <AutoBackupSection
      key="auto"
      startWithCheck={route.params?.section === 'check'}
      formOpen={openForm === 'auto'}
      onFormOpenChange={setAutoFormOpen}
    />
  );

  const moreSection = (
    <Section key="more" title="Be ready">
      {hasAutoPassword || exported ? (
        <ListRow
          icon="document-text-outline"
          title="Emergency sheet"
          subtitle="Print a page and write your backup password on it"
          onPress={() => navigation.navigate('EmergencySheet')}
        />
      ) : null}
      <ListRow
        icon="phone-portrait-outline"
        title="Move to a new phone"
        subtitle="Send your vault across with a one-off code"
        onPress={() => navigation.navigate('MovePhone')}
        disabled={busy}
      />
    </Section>
  );

  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {orphanCallout}
        {restoreFirst
          ? [restoreSection, resultCallout, autoSection, exportSection, moreSection]
          : [autoSection, exportSection, restoreSection, resultCallout, moreSection]}
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

export default BackupScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
  },
  callout: { marginBottom: layout.sectionGap },
  result: { marginBottom: layout.sectionGap },
  form: { gap: 14, padding: 16 },
  kdfBox: { gap: 6 },
  fieldLabel: { ...textStyles.footnote, fontWeight: '600', color: colors.textSoft, paddingHorizontal: 4 },
  kdfHelper: { ...textStyles.footnote, paddingHorizontal: 4 },
  muted: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center' },
}));
