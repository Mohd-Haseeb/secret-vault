import * as FileSystem from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import React, { useEffect, useRef, useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Callout, haptics, Section, SegmentedControl } from '../components/ui';
import { layout } from '../theme';
import { makeStyles } from '../theming';
import {
  buildEmergencySheetHtml,
  emergencySheetContent,
  PAPER_POINTS,
  paperForLocale,
  PaperSize,
} from '../vault/emergencySheet';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

const PAPER_OPTIONS: { value: PaperSize; label: string }[] = [
  { value: 'a4', label: 'A4' },
  { value: 'letter', label: 'US Letter' },
];
/** iOS takes page margins here; Android reads them from the page's CSS. */
const IOS_MARGINS = { top: 40, right: 40, bottom: 40, left: 40 };
const FILE_NAME = 'Secret-Vault-emergency-sheet.pdf';

function deviceLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

/** One printable page on how to get the vault back. It holds no secrets; those are written by hand. */
const EmergencySheetScreen: React.FC = () => {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { noteLeavingApp } = useVaultActions();
  const backupFolder = useVaultState((s) => s.autoBackup.folderLabel ?? null);
  const usesVaultPassword = useVaultState((s) => s.vaultGate.password !== 'off');
  const [paper, setPaper] = useState<PaperSize>(() => paperForLocale(deviceLocale()));
  const [busy, setBusy] = useState<'print' | 'pdf' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const inFlight = useRef(false);
  const pdfRef = useRef<string | null>(null);

  const content = emergencySheetContent({ backupFolder, usesVaultPassword });
  const printOptions = () => ({
    html: buildEmergencySheetHtml({ backupFolder, usesVaultPassword }),
    ...PAPER_POINTS[paper],
    ...(Platform.OS === 'ios' ? { margins: IOS_MARGINS } : null),
  });

  // The shared copy stays until the screen closes: the app it was sent to may still be reading it.
  useEffect(
    () => () => {
      if (pdfRef.current) void FileSystem.deleteAsync(pdfRef.current, { idempotent: true }).catch(() => undefined);
    },
    [],
  );

  const run = async (kind: 'print' | 'pdf', task: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(kind);
    setProblem(null);
    try {
      await task();
    } catch (error) {
      // iOS rejects when the print sheet is simply closed.
      if (!(error instanceof Error && /did not complete/i.test(error.message))) {
        haptics.warning();
        setProblem(kind === 'print' ? 'Couldn’t print. Save it as a PDF instead.' : 'Couldn’t make the PDF. Try again.');
      }
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  };

  const print = () =>
    run('print', async () => {
      noteLeavingApp();
      await Print.printAsync(printOptions());
    });

  const sharePdf = () =>
    run('pdf', async () => {
      if (!(await Sharing.isAvailableAsync())) {
        setProblem('Sharing isn’t available on this phone. Print it instead.');
        return;
      }
      const { uri } = await Print.printToFileAsync(printOptions());
      const target = `${FileSystem.cacheDirectory}${FILE_NAME}`;
      await FileSystem.deleteAsync(target, { idempotent: true });
      await FileSystem.moveAsync({ from: uri, to: target });
      pdfRef.current = target;
      noteLeavingApp();
      await Sharing.shareAsync(target, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
        dialogTitle: 'Save the emergency sheet',
      });
    });

  return (
    <View style={styles.screen}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <Callout
          tone="info"
          title="No passwords are printed"
          body="Print the page, then write them in by hand. Keep it somewhere safe."
          style={styles.gap}
        />
        {problem ? <Callout tone="danger" title={problem} style={styles.gap} /> : null}

        <Section title="On the page" plain>
          <View style={styles.page}>
            <Text style={styles.title} accessibilityRole="header">
              {content.title}
            </Text>
            <Text style={styles.body}>{content.about}</Text>
            <Text style={styles.heading}>{content.backupsTitle}</Text>
            <Text style={styles.body}>{content.backups}</Text>
            <Text style={styles.heading}>{content.stepsTitle}</Text>
            {content.steps.map((step, index) => (
              <Text key={step} style={styles.body}>
                {index + 1}. {step}
              </Text>
            ))}
            <Text style={styles.heading}>{content.linesTitle}</Text>
            {content.lines.map((line) => (
              <View key={line} style={styles.line}>
                <Text style={styles.lineLabel}>{line}</Text>
              </View>
            ))}
            <Text style={styles.heading}>{content.warningTitle}</Text>
            <Text style={styles.body}>{content.warning}</Text>
          </View>
        </Section>

        <Section title="Paper size" plain>
          <SegmentedControl options={PAPER_OPTIONS} value={paper} onChange={setPaper} accessibilityLabel="Paper size" />
        </Section>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
        <Button
          title="Print"
          icon="print-outline"
          onPress={() => void print()}
          loading={busy === 'print'}
          disabled={busy !== null}
          size="lg"
          fullWidth
        />
        <Button
          title="Save or share PDF"
          icon="share-outline"
          variant="secondary"
          onPress={() => void sharePdf()}
          loading={busy === 'pdf'}
          disabled={busy !== null}
          fullWidth
        />
      </View>
    </View>
  );
};

export default EmergencySheetScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 16,
  },
  gap: { marginBottom: layout.sectionGap },
  page: { gap: 6 },
  title: textStyles.title,
  heading: { ...textStyles.headline, marginTop: 10 },
  body: { ...textStyles.subhead, color: colors.textMuted },
  line: { minHeight: 44, justifyContent: 'flex-end', borderBottomWidth: 1, borderBottomColor: colors.outline },
  lineLabel: { ...textStyles.footnote, color: colors.textMuted, paddingBottom: 2 },
  footer: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: 12,
    gap: 8,
    backgroundColor: colors.background,
  },
}));
