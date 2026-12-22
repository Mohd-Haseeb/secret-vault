import { useFocusEffect } from '@react-navigation/native';
import { useHeaderHeight } from '@react-navigation/elements';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, TextInput, View } from 'react-native';
import { hasNativeArgon2id } from '../../modules/vault-autofill';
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
  return `${verified.entryCount} ${verified.entryCount === 1 ? 'entry' : 'entries'}${
    date ? `, made ${date}` : ''
  }${formatMeta ? ` (${formatMeta})` : ''}. Nothing was restored.`;
}

const BackupScreen: React.FC<Props> = ({ navigation, route }) => {
  const styles = useStyles();
  const {
    exportBackup,
    importBackup,
    verifyBackupFile,
    discardExportedBackup,
    noteLeavingApp,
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
  const [exporting, setExporting] = useState(false);
  const [file, setFile] = useState<{ uri: string; name: string } | null>(null);
  const [importPw, setImportPw] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFailed, setImportFailed] = useState(false);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<BackupVerifyResult | null>(null);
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

  const doExport = async () => {
    if (!canExport) return;
    setExporting(true);
    let uri: string | null = null;
    try {
      uri = kdf === 'argon2id' ? await exportBackup(pw, { kdf }) : await exportBackup(pw);
      if (uri) {
        haptics.success();
        try {
          if (await Sharing.isAvailableAsync()) {
            noteLeavingApp();
            await Sharing.shareAsync(uri, {
              mimeType: 'application/octet-stream',
              UTI: 'public.data',
              dialogTitle: 'Save Secret Vault backup',
            });
          }
        } catch {
          // Share sheet dismissed or failed; the temp file is still removed below.
        }
      }
    } finally {
      if (uri) {
        await discardExportedBackup(uri);
        clearExportForm();
        setKdf('pbkdf2');
      }
      setExporting(false);
      if (uri) setOpenForm((current) => (current === 'export' ? null : current));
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
      ].join(', ') + '.'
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
            onSubmitEditing={() => void doExport()}
            error={confirmError}
          />
          <Button
            title={exporting ? 'Encrypting…' : 'Export encrypted backup'}
            icon="lock-closed-outline"
            onPress={() => void doExport()}
            disabled={!canExport}
            loading={exporting}
            size="lg"
            fullWidth
          />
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
                ? 'Couldn’t restore this file. Check the password and that it’s a Secret Vault backup.'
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
          {verified ? (
            <View accessibilityLiveRegion="polite">
              <Callout
                tone={verified.ok ? 'success' : 'warning'}
                title={verified.ok ? 'Backup is readable' : verifyFailureTitle(verified.reason)}
                body={verified.ok ? verifySuccessBody(verified) : undefined}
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
            tone="success"
            title="Restore complete"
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

  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {orphanCallout}
        {restoreFirst
          ? [restoreSection, resultCallout, autoSection, exportSection]
          : [autoSection, exportSection, restoreSection, resultCallout]}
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
