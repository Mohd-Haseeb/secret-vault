import { NativeStackScreenProps } from '@react-navigation/native-stack';
import * as DocumentPicker from 'expo-document-picker';
import FadeIn from '../components/app/FadeIn';
import { animateNextLayout } from '../components/ui/motion';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Callout, haptics, ListRow, Section } from '../components/ui';
import { IMPORT_SOURCES, importSourceName } from '../import/formats';
import type { ImportPreview, ImportSource, ImportSummary } from '../import/types';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles } from '../theming';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'Import'>;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Imported 3 entries (2 logins, 1 note). 1 already in the vault." Zero clauses are left out. */
export function importCompleteBody(r: ImportSummary): string {
  const kinds = [
    r.logins > 0 ? plural(r.logins, 'login', 'logins') : null,
    r.notes > 0 ? plural(r.notes, 'note', 'notes') : null,
    r.cards > 0 ? plural(r.cards, 'card', 'cards') : null,
  ].filter(Boolean);
  const parts = [`Imported ${plural(r.imported, 'entry', 'entries')}${kinds.length ? ` (${kinds.join(', ')})` : ''}.`];
  if (r.duplicates > 0) parts.push(`${r.duplicates} already in the vault.`);
  if (r.skippedTotal > 0) parts.push(`${r.skippedTotal} skipped.`);
  return parts.join(' ');
}

const ImportScreen: React.FC<Props> = ({ navigation }) => {
  const styles = useStyles();
  const { previewImport, commitImport, discardImportPreview, noteLeavingApp } = useVaultActions();
  const lockVersion = useVaultState((s) => s.lockVersion);
  const insets = useSafeAreaInsets();
  const [file, setFile] = useState<{ uri: string; name: string } | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<null | 'reading' | 'importing'>(null);
  const [result, setResult] = useState<ImportSummary | null>(null);
  /** The source row being re-read (shows progress on that row). */
  const [readingSource, setReadingSource] = useState<ImportSource | null>(null);

  // Plaintext lives in the provider, not here; this drops it and the picked file's cache copy.
  const reset = useCallback(() => {
    void discardImportPreview();
    setFile(null);
    setPreview(null);
    setChoosing(false);
    setFailed(false);
  }, [discardImportPreview]);

  // Bumped on every reset: a file read that finishes after Cancel, blur or lock is ignored.
  const generation = useRef(0);
  const picking = useRef(false);
  const resetRef = useRef(() => {});
  resetRef.current = () => {
    generation.current += 1;
    reset();
  };

  const isFirstLockRender = useRef(true);
  useEffect(() => {
    if (isFirstLockRender.current) {
      isFirstLockRender.current = false;
      return;
    }
    resetRef.current();
    setResult(null);
  }, [lockVersion]);

  useEffect(() => {
    const unsubscribe = navigation.addListener('blur', () => {
      resetRef.current();
      setResult(null);
    });
    return () => {
      unsubscribe();
      void discardImportPreview();
    };
  }, [navigation, discardImportPreview]);

  const read = async (uri: string, source?: ImportSource) => {
    const gen = generation.current;
    setBusy('reading');
    setFailed(false);
    try {
      // Let the spinner paint before the (synchronous) parse of a big file.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const next = await previewImport(uri, source);
      if (gen !== generation.current) {
        // Lock, cancel or blur mid-read: the provider may have stored the parsed file; drop it.
        void discardImportPreview();
        return;
      }
      if (next) {
        setPreview(next);
        setChoosing(next.source === null);
      } else {
        setPreview(null);
        setFile(null);
        setFailed(true);
        haptics.warning();
      }
    } finally {
      setBusy(null);
      setReadingSource(null);
    }
  };

  const pick = async () => {
    if (busy || picking.current) return;
    picking.current = true;
    let asset: DocumentPicker.DocumentPickerAsset | undefined;
    try {
      noteLeavingApp();
      const res = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
      asset = res.canceled ? undefined : res.assets[0];
    } catch {
      haptics.warning();
    } finally {
      picking.current = false;
    }
    if (!asset) return;
    setResult(null);
    setFile({ uri: asset.uri, name: asset.name });
    await read(asset.uri);
  };

  const doImport = async () => {
    if (!preview || busy) return;
    const gen = generation.current;
    setBusy('importing');
    try {
      // Always asks for device auth (see VaultActions.commitImport).
      await new Promise((resolve) => setTimeout(resolve, 0));
      const summary = await commitImport();
      if (summary && gen === generation.current) {
        haptics.success();
        setResult(summary);
        setFile(null);
        setPreview(null);
      }
    } finally {
      setBusy(null);
    }
  };

  const cancel = () => {
    reset();
    setResult(null);
  };

  const showPicker = !preview && !result;

  return (
    <View style={styles.screen}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        {result ? (
          <FadeIn rise>
          <View accessibilityLiveRegion="polite">
            <Callout
              tone="success"
              title="Import complete"
              body={importCompleteBody(result)}
              style={styles.gap}
            />
            <Callout
              tone="warning"
              title="Delete the exported file"
              body="The file you imported isn’t encrypted. Delete it from your phone (and Downloads/Drive) now."
              style={styles.gap}
            />
            <Button title="Done" onPress={() => navigation.goBack()} size="lg" fullWidth />
          </View>
          </FadeIn>
        ) : null}

        {showPicker ? (
          <FadeIn rise style={styles.stack}>
            <Text style={styles.intro}>
              Move your logins in from another password manager. Export a file from that app, then choose it
              here. Everything stays on this phone.
            </Text>
            <Section title="2FA codes">
              <ListRow
                icon="qr-code-outline"
                title="Google Authenticator"
                subtitle="In that app: Transfer accounts, then Export accounts. Scan the codes it shows."
                subtitleLines={4}
                onPress={() => navigation.navigate('TotpScan', { mode: 'import' })}
                disabled={busy !== null}
              />
            </Section>
            {failed ? (
              <Callout
                tone="danger"
                title="Couldn’t read that file"
                body="Check that it’s an unencrypted export from one of the apps below."
                style={styles.gap}
              />
            ) : null}
            <Section title="Supported apps">
              {IMPORT_SOURCES.map((item) => (
                <ListRow key={item.source} title={item.name} subtitle={item.hint} />
              ))}
            </Section>
          </FadeIn>
        ) : null}

        {preview ? (
          <FadeIn rise style={styles.stack}>
            {file ? <Text style={styles.muted}>{file.name}</Text> : null}
            {preview.source === null ? (
              <Callout
                tone="warning"
                title="Which app is this from?"
                body="Secret Vault couldn’t tell. Choose the app the file came from."
                style={styles.gap}
              />
            ) : busy === 'reading' ? null : (
              <Section title="Ready to import">
                <ListRow title="Detected" value={importSourceName(preview.source)} />
                <ListRow title="Logins" value={String(preview.logins)} />
                <ListRow title="Secure notes" value={String(preview.notes)} />
                <ListRow title="Cards" value={String(preview.cards)} />
                <ListRow title="Duplicates (skipped)" value={String(preview.duplicates)} />
                {preview.skipped.map((item) => (
                  <ListRow key={item.reason} title={`Skipped: ${item.reason}`} value={String(item.count)} />
                ))}
              </Section>
            )}
            {busy === 'reading' ? (
              <Text style={styles.muted} accessibilityLiveRegion="polite">
                Reading the file…
              </Text>
            ) : null}
            {preview.source !== null && busy !== 'reading' && preview.droppedFields > 0 ? (
              <Callout
                tone="info"
                title="Some fields can’t be imported"
                body={`${plural(preview.droppedFields, 'entry has', 'entries have')} custom fields that Secret Vault leaves out.`}
                style={styles.gap}
              />
            ) : null}
            {preview.source !== null && busy !== 'reading' && preview.invalidTotp > 0 ? (
              <Callout
                tone="info"
                title="Some 2FA codes skipped"
                body={`${plural(preview.invalidTotp, '2FA secret wasn’t', '2FA secrets weren’t')} valid and was left out.`}
                style={styles.gap}
              />
            ) : null}

            {choosing && file ? (
              <View style={styles.actions}>
                <Section title="Choose the source" style={styles.noMargin}>
                  {IMPORT_SOURCES.map((item) => (
                    <ListRow
                      key={item.source}
                      title={item.name}
                      onPress={() => {
                        setReadingSource(item.source);
                        void read(file.uri, item.source);
                      }}
                      disabled={busy !== null}
                      loading={readingSource === item.source}
                    />
                  ))}
                </Section>
                <Button title="Cancel" variant="secondary" onPress={cancel} disabled={busy !== null} fullWidth />
              </View>
            ) : (
              <View style={styles.actions}>
                {preview.source !== null ? (
                  <Button
                    title={
                      busy === 'importing'
                        ? 'Importing…'
                        : `Import ${plural(preview.importable, 'entry', 'entries')}`
                    }
                    icon="download-outline"
                    onPress={() => void doImport()}
                    disabled={preview.importable === 0 || busy !== null}
                    loading={busy === 'importing'}
                    size="lg"
                    fullWidth
                  />
                ) : null}
                {preview.source !== null ? (
                  <Button
                    title="Wrong app? Choose source"
                    variant="secondary"
                    onPress={() => {
                      animateNextLayout('expand');
                      setChoosing(true);
                    }}
                    disabled={busy !== null}
                    fullWidth
                  />
                ) : null}
                <Button title="Cancel" variant="secondary" onPress={cancel} disabled={busy === 'importing'} fullWidth />
              </View>
            )}
          </FadeIn>
        ) : null}
      </ScrollView>
      {showPicker ? (
        // Pinned in the thumb zone, so it's visible without scrolling past the app list.
        <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
          <Button
            title={busy === 'reading' ? 'Reading…' : 'Choose file'}
            icon="document-outline"
            onPress={() => void pick()}
            loading={busy === 'reading'}
            disabled={busy !== null}
            size="lg"
            fullWidth
          />
          <Text style={styles.muted}>
            The export file isn’t encrypted. Secret Vault reads it once and never keeps a copy.
          </Text>
        </View>
      ) : null}
    </View>
  );
};

export default ImportScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  screen: { flex: 1 },
  footer: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: 12,
    gap: 8,
    backgroundColor: colors.background,
  },
  noMargin: { marginBottom: 0 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
    gap: 16,
  },
  stack: { gap: 16 },
  intro: { ...textStyles.body, color: colors.textMuted },
  muted: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center' },
  gap: { marginBottom: 4 },
  actions: { gap: 12 },
}));
