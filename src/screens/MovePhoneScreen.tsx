import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useHeaderHeight } from '@react-navigation/elements';
import { Button, Callout, haptics, ListRow, Section, TextField } from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import { layout, radii } from '../theme';
import { makeStyles } from '../theming';
import type { BackupImportResult } from '../types';
import { generateTransferCode, normalizeTransferCode } from '../vault/transferCode';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'MovePhone'>;
type Navigation = Props['navigation'];
type Role = 'old' | 'new';

const plural = (n: number) => `${n} ${n === 1 ? 'entry' : 'entries'}`;

/** Runs `drop` before the next paint when the vault locks, and when the screen is left. */
function useDropOnLockOrBlur(navigation: Navigation, drop: () => void) {
  const lockVersion = useVaultState((s) => s.lockVersion);
  const seen = useRef(lockVersion);
  useLayoutEffect(() => {
    if (seen.current === lockVersion) return;
    seen.current = lockVersion;
    drop();
  }, [lockVersion, drop]);
  useEffect(() => navigation.addListener('blur', drop), [navigation, drop]);
}

/** Moves the vault with an ordinary encrypted backup: nothing new in the file format. */
const MovePhoneScreen: React.FC<Props> = ({ navigation, route }) => {
  const styles = useStyles();
  const headerHeight = useHeaderHeight();
  const [role, setRole] = useState<Role | undefined>(route.params?.role);

  return (
    <KeyboardAvoidingView style={styles.screen} behavior="padding" keyboardVerticalOffset={headerHeight}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {role === 'old' ? (
          <OldPhone navigation={navigation} />
        ) : role === 'new' ? (
          <NewPhone navigation={navigation} />
        ) : (
          <Section title="Which phone is this?" footer="Secret Vault moves your vault in an encrypted file. Nothing goes online.">
            <ListRow
              icon="share-outline"
              title="My old phone"
              subtitle="Send your vault from here"
              onPress={() => setRole('old')}
            />
            <ListRow
              icon="download-outline"
              title="My new phone"
              subtitle="Bring your vault here"
              onPress={() => setRole('new')}
            />
          </Section>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
};

export default MovePhoneScreen;

const OldPhone: React.FC<{ navigation: Navigation }> = ({ navigation }) => {
  const styles = useStyles();
  const { exportBackup, discardExportedBackup, noteLeavingApp } = useVaultActions();
  const entryCount = useVaultState((s) => s.entries.length);
  const loadError = useVaultState((s) => s.loadError);
  const [code, setCode] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Bumped when the code is dropped: a file still being made for it is no longer wanted. */
  const generation = useRef(0);
  const inFlight = useRef(false);
  /**
   * Kept until the screen closes or a new file replaces it. The share sheet closes as soon as an
   * app is picked, but Quick Share may read the file only once the other phone accepts it.
   */
  const sharedUri = useRef<string | null>(null);

  const drop = useCallback(() => {
    generation.current += 1;
    setCode(null);
  }, []);
  useDropOnLockOrBlur(navigation, drop);
  const discardShared = useCallback(async () => {
    const uri = sharedUri.current;
    sharedUri.current = null;
    if (uri) await discardExportedBackup(uri);
  }, [discardExportedBackup]);
  useEffect(
    () => () => {
      generation.current += 1;
      void discardShared();
    },
    [discardShared],
  );

  const makeFile = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    setCode(null);
    const started = generation.current;
    let uri: string | null = null;
    try {
      // Before the export: files made on the same day have the same name.
      await discardShared();
      const words = generateTransferCode();
      // Asks for device auth itself.
      uri = await exportBackup(words.join(' '));
      if (!uri || started !== generation.current) return;
      if (!(await Sharing.isAvailableAsync())) {
        setProblem('Sharing isn’t available on this phone. Use Backup & restore instead.');
        return;
      }
      haptics.success();
      setCode(words);
      sharedUri.current = uri;
      noteLeavingApp();
      await Sharing.shareAsync(uri, {
        mimeType: 'application/octet-stream',
        UTI: 'public.data',
        dialogTitle: 'Send to your new phone',
      });
    } catch {
      setCode(null);
      setProblem('The file couldn’t be shared. Try again.');
      sharedUri.current = null;
    } finally {
      // Never shared, so nothing can still be reading it.
      if (uri && sharedUri.current !== uri) await discardExportedBackup(uri);
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <>
      <Section title="On this phone">
        <ListRow
          icon="lock-closed-outline"
          title="1. Make a transfer file"
          subtitle="An encrypted copy of your vault, locked with a code made for this move."
          subtitleLines={4}
        />
        <ListRow
          icon="paper-plane-outline"
          title="2. Send it to the new phone"
          subtitle={`Pick ${Platform.OS === 'ios' ? 'AirDrop' : 'Quick Share'} in the share sheet.`}
          subtitleLines={4}
        />
        <ListRow
          icon="keypad-outline"
          title="3. Type the code there"
          subtitle="Install Secret Vault, open Move to a new phone, pick the file and type the code."
          subtitleLines={4}
        />
      </Section>

      {problem ? <Callout tone="danger" title={problem} style={styles.gap} /> : null}

      {code ? (
        <View style={styles.gap}>
          <Text style={styles.codeHeading} accessibilityRole="header">
            Transfer code
          </Text>
          <View style={styles.code} accessible accessibilityLabel={`Transfer code: ${code.join(', ')}`}>
            {code.map((word, index) => (
              <View key={index} style={styles.word}>
                <Text style={styles.wordNumber}>{index + 1}</Text>
                <Text style={styles.wordText}>{word}</Text>
              </View>
            ))}
          </View>
          <Text style={styles.note}>Type these words on the new phone, in this order.</Text>
          <Callout
            tone="warning"
            title="Don’t send the code"
            body="Read it from this screen. Whoever gets both the file and the code can open your vault."
          />
          <Callout
            tone="info"
            title="Keep this screen open"
            body="The code is cleared if this phone locks or you leave. If that happens, make a new file and send that one."
          />
          <Callout
            tone="warning"
            title="Don’t erase this phone yet"
            body="Wait until the new phone works and your entries are there."
          />
        </View>
      ) : null}

      {entryCount === 0 ? (
        <Text style={styles.note}>Your vault is empty, so there’s nothing to move yet.</Text>
      ) : null}
      <Button
        title={busy ? 'Making the file…' : code ? 'Make a new file' : 'Make transfer file'}
        icon="lock-closed-outline"
        variant={code ? 'secondary' : 'primary'}
        onPress={() => void makeFile()}
        loading={busy}
        disabled={busy || entryCount === 0 || !!loadError}
        size="lg"
        fullWidth
      />
    </>
  );
};

const NewPhone: React.FC<{ navigation: Navigation }> = ({ navigation }) => {
  const styles = useStyles();
  const { importBackup, discardExportedBackup, noteLeavingApp } = useVaultActions();
  const autofillSupported = useVaultState((s) => s.autofill.supported);
  const [file, setFile] = useState<{ uri: string; name: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [result, setResult] = useState<BackupImportResult | null>(null);
  const picking = useRef(false);
  const pickedUri = useRef<string | null>(null);

  const drop = useCallback(() => setCode(''), []);
  useDropOnLockOrBlur(navigation, drop);

  const discardPicked = useCallback(() => {
    const uri = pickedUri.current;
    pickedUri.current = null;
    if (uri) void discardExportedBackup(uri);
  }, [discardExportedBackup]);
  useEffect(() => discardPicked, [discardPicked]);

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
        setFailed(false);
      }
    } catch {
      haptics.warning();
    } finally {
      picking.current = false;
    }
  };

  const restore = async () => {
    if (!file || !code || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      // As typed second, so an ordinary backup password that looks like a code works too.
      const normalized = normalizeTransferCode(code);
      const restored =
        normalized && normalized !== code
          ? await importBackup(file.uri, normalized, code)
          : await importBackup(file.uri, code);
      if (restored) {
        haptics.success();
        discardPicked();
        setCode('');
        setFile(null);
        setResult(restored);
      } else {
        haptics.warning();
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  };

  if (result) {
    const missingFiles = result.filesFailed + result.filesOverLimit;
    const missingEntries = result.entriesDamaged ?? 0;
    return (
      <>
        <View accessibilityLiveRegion="polite" style={styles.gap}>
          <Callout
            tone="success"
            title="Your vault is here"
            body={[
              `${plural(result.imported)} restored.`,
              result.skippedExisting > 0 ? `${result.skippedExisting} already here.` : null,
            ]
              .filter(Boolean)
              .join(' ')}
          />
          {missingEntries > 0 ? (
            <Callout
              tone="warning"
              title={`${plural(missingEntries)} couldn’t be moved`}
              body="Part of the transfer file is damaged. Keep your old phone until you’ve found what’s missing."
            />
          ) : null}
          {missingFiles > 0 ? (
            <Callout
              tone="warning"
              title={`${missingFiles} attached ${missingFiles === 1 ? 'file is' : 'files are'} missing`}
              body={
                result.filesOverLimit > 0
                  ? 'All files together can be up to 20 MB on this phone. Their entries are here without them, so keep the transfer file and your old phone until you’ve saved those files elsewhere.'
                  : 'They’re damaged in the transfer file. Their entries are here without them, so keep your old phone until you’ve saved those files elsewhere.'
              }
            />
          ) : null}
        </View>
        <Section title="Set these up again" footer="These stay on the old phone and don’t move.">
          <ListRow
            icon="key-outline"
            title="Vault password"
            subtitle="If you used one, set it again"
            onPress={() => navigation.navigate('VaultPassword')}
          />
          <ListRow
            icon="archive-outline"
            title="Automatic backups"
            subtitle="Choose a folder and password again"
            onPress={() => navigation.navigate('Backup')}
          />
          {autofillSupported ? (
            <ListRow
              icon="flash-outline"
              title="Autofill"
              subtitle="Turn it on for this phone"
              onPress={() => navigation.navigate('Settings')}
            />
          ) : null}
        </Section>
        <View style={styles.gap}>
          <Callout
            tone="info"
            title="Passkeys come along"
            body="One made inside an app may be tied to that app, so check you can still sign in."
          />
          {missingFiles === 0 && missingEntries === 0 ? (
            <Callout
              tone="warning"
              title="Delete the transfer file"
              body="Once your entries look right, delete the file from this phone’s downloads."
            />
          ) : null}
        </View>
        <Button
          title="Done"
          onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.replace('VaultList'))}
          size="lg"
          fullWidth
        />
      </>
    );
  }

  return (
    <>
      <Section
        title="From your old phone"
        footer="On the old phone, open Settings, then Move to a new phone, and make a transfer file. Send it to this phone."
      >
        <ListRow
          icon="document-outline"
          title={file ? file.name : 'Choose transfer file'}
          subtitle={file ? 'Tap to choose a different file' : 'Often in Downloads. It ends in .svbackup'}
          onPress={() => void pick()}
          disabled={busy}
        />
      </Section>
      <View style={styles.gap}>
        <TextField
          label="Transfer code"
          value={code}
          onChangeText={(value) => {
            setCode(value);
            setFailed(false);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          textContentType="none"
          importantForAutofill="no"
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={() => void restore()}
          helper="The six words shown on the old phone, with spaces between them."
          error={failed ? 'Nothing was restored. Check the words, the file you picked, and that this phone has free space.' : null}
        />
        <Button
          title={busy ? 'Restoring…' : 'Restore my vault'}
          icon="download-outline"
          onPress={() => void restore()}
          disabled={!file || !code || busy}
          loading={busy}
          size="lg"
          fullWidth
        />
      </View>
    </>
  );
};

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
  gap: { gap: 12, marginBottom: layout.sectionGap },
  note: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center', marginBottom: 12 },
  codeHeading: { ...textStyles.sectionHeader, paddingHorizontal: 4 },
  code: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  word: {
    flexGrow: 1,
    flexBasis: '45%',
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  wordNumber: { ...textStyles.caption, color: colors.textMuted },
  wordText: { ...textStyles.title, flexShrink: 1 },
}));
