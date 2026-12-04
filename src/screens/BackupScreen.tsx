import { useHeaderHeight } from '@react-navigation/elements';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import FadeIn from '../components/app/FadeIn';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, ScrollView, Text, TextInput, View } from 'react-native';
import AutoBackupSection, { ExpandChevron } from '../components/app/AutoBackupSection';
import StrengthMeter from '../components/app/StrengthMeter';
import { Button, Callout, haptics, ListRow, Section, TextField } from '../components/ui';
import { animateNextLayout } from '../components/ui/motion';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles } from '../theming';
import { BackupImportResult } from '../types';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import { MIN_BACKUP_PASSWORD_LENGTH } from '../backup/constants';

type Props = NativeStackScreenProps<RootStackParamList, 'Backup'>;


/** Which collapsible form is open; at most one, so one primary button shows at a time. */
type OpenForm = 'auto' | 'export' | null;

const BackupScreen: React.FC<Props> = ({ navigation, route }) => {
  const styles = useStyles();
  const { exportBackup, importBackup, discardExportedBackup, noteLeavingApp } = useVaultActions();
  const headerHeight = useHeaderHeight();
  // `section: 'restore'` (empty vault → "Restore from a backup") puts Restore first.
  const restoreFirst = route.params?.section === 'restore';
  const entryCount = useVaultState((s) => s.entries.length);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const [openForm, setOpenForm] = useState<OpenForm>(null);
  const setAutoFormOpen = useCallback(
    (open: boolean) => setOpenForm((current) => (open ? 'auto' : current === 'auto' ? null : current)),
    [],
  );
  const confirmRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [pw, setPw] = useState('');
  const [pwBlurred, setPwBlurred] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [exporting, setExporting] = useState(false);
  const [file, setFile] = useState<{ uri: string; name: string } | null>(null);
  const [importPw, setImportPw] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFailed, setImportFailed] = useState(false);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const lockVersion = useVaultState((s) => s.lockVersion);

  // Typed backup passwords don't survive a lock (the eye toggle could show them after).
  const isFirstLockRender = useRef(true);
  useEffect(() => {
    if (isFirstLockRender.current) {
      isFirstLockRender.current = false;
      return;
    }
    setPw('');
    setConfirm('');
    setImportPw('');
    setPwBlurred(false);
  }, [lockVersion]);
  const busy = exporting || importing;

  // Leaving the screen (something opened on top) drops typed passwords too, like a lock.
  useEffect(
    () =>
      navigation.addListener('blur', () => {
        setPw('');
        setConfirm('');
        setImportPw('');
        setPwBlurred(false);
      }),
    [navigation],
  );

  // The picked backup is copied into the cache; remove that copy once it's no longer needed
  // (after a restore, when another file is picked, and when leaving the screen).
  const pickedUri = useRef<string | null>(null);
  const discardPicked = useCallback(() => {
    const uri = pickedUri.current;
    pickedUri.current = null;
    if (uri) void discardExportedBackup(uri);
  }, [discardExportedBackup]);
  useEffect(() => discardPicked, [discardPicked]);

  const tooShort = pw.length > 0 && pw.length < MIN_BACKUP_PASSWORD_LENGTH;
  const pwError = tooShort && (pwBlurred || confirm.length > 0) ? `Use at least ${MIN_BACKUP_PASSWORD_LENGTH} characters.` : null;
  const confirmError =
    confirm.length > 0 && confirm !== pw && (confirm.length >= pw.length || !pw.startsWith(confirm))
      ? 'Passwords don’t match.'
      : null;
  const canExport = pw.length >= MIN_BACKUP_PASSWORD_LENGTH && pw === confirm && !busy;

  const doExport = async () => {
    if (!canExport) return;
    setExporting(true);
    let uri: string | null = null;
    try {
      // Always asks for device auth (see VaultContextValue.exportBackup).
      uri = await exportBackup(pw);
      if (uri) {
        haptics.success();
        try {
          if (await Sharing.isAvailableAsync()) {
            // Choosing where to save is a deliberate trip out of the app: lock grace.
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
      if (uri) await discardExportedBackup(uri);
      setPw('');
      setConfirm('');
      setPwBlurred(false);
      setExporting(false);
      if (uri) setOpenForm((current) => (current === 'export' ? null : current));
    }
  };

  const toggleExport = () => {
    animateNextLayout('expand');
    setPw('');
    setConfirm('');
    setPwBlurred(false);
    setOpenForm((current) => (current === 'export' ? null : 'export'));
  };

  const picking = useRef(false);
  const pick = async () => {
    // A second tap while the picker is opening would make it throw ("picking in progress").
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
        setImportFailed(false);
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

  const summary = result
    ? [
        `Imported ${result.imported} ${result.imported === 1 ? 'entry' : 'entries'}`,
        `skipped ${result.skippedExisting} already in the vault`,
        `renamed ${result.renamed}`,
      ].join(', ') + '.'
    : null;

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
          <TextField
            label="Backup password"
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
            // Primary only when no other form is open (one primary per screen).
            variant={openForm === null ? 'primary' : 'secondary'}
            onPress={() => void doImport()}
            disabled={!importPw || busy}
            loading={importing}
            size={openForm === null ? 'lg' : 'md'}
            fullWidth
          />
        </View>
      ) : null}
    </Section>
  );

  const resultCallout = summary ? (
    <View
      key="result"
      style={styles.result}
      // Bring the result into view: Restore can sit below the fold.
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
    <AutoBackupSection key="auto" formOpen={openForm === 'auto'} onFormOpenChange={setAutoFormOpen} />
  );

  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <ScrollView ref={scrollRef} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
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
  result: { marginBottom: layout.sectionGap },
  form: { gap: 14, padding: 16 },
  muted: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center' },
}));
