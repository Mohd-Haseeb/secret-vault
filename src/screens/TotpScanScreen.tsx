import Ionicons from '@expo/vector-icons/Ionicons';
import { CommonActions, useIsFocused } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { CameraView, scanFromURLAsync, useCameraPermissions } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import IconButton from '../components/IconButton';
import { Button, EmptyState, haptics } from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import { radii, themes } from '../theme';
import { ForcedTheme, makeStyles, useTheme } from '../theming';
import { HAS_PHOTO_PICKER, pickPhoto } from '../utils/pickPhoto';
import {
  addMigrationPayload,
  addScannedAccount,
  clearImportSession,
  readImportSession,
} from '../vault/totpImportSession';
import { isMigrationUri, MigrationPayload, parseMigrationUri } from '../vault/totpMigration';
import { parseTotp, serializeTotp } from '../vault/vaultHelpers';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'TotpScan'>;

/** Largest scanning window; smaller on short (landscape) windows. */
const MAX_FRAME = 248;
/** How long a scan error stays up. */
const MESSAGE_MS = 3000;
const CORNER = 34;
const CORNER_WIDTH = 4;
// The camera preview is dark in both themes, so everything drawn over it uses the dark palette.
const onCamera = themes.dark.colors;
const ON_CAMERA_TEXT = '#ffffff';
const NOT_A_SETUP_CODE = 'That QR code is not a 2FA (TOTP) setup code.';
const NOT_AN_IMPORT_CODE = 'That QR code isn’t a Google Authenticator export or a 2FA setup code.';
const UNREADABLE_EXPORT = 'That export code couldn’t be read. Try again.';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Counts only: the scanned accounts themselves stay in the import session. */
function importProgress() {
  const session = readImportSession();
  return { accounts: session.accounts.length, scanned: session.scannedParts, total: session.totalParts };
}

/** L-shaped corner marks around the scanning window. */
const Corners: React.FC<{ color: string }> = ({ color }) => {
  const styles = useStyles();
  return (
    <>
      <View style={[styles.corner, styles.topLeft, { borderColor: color }]} />
      <View style={[styles.corner, styles.topRight, { borderColor: color }]} />
      <View style={[styles.corner, styles.bottomLeft, { borderColor: color }]} />
      <View style={[styles.corner, styles.bottomRight, { borderColor: color }]} />
    </>
  );
};

/** True for an otpauth://totp/ URI that parses. */
export function isTotpSetupUri(text: string): boolean {
  return /^otpauth:\/\/totp\//i.test(text) && !!parseTotp(text);
}

/**
 * Scanning window size: at most 248, and at most 60% of the window's short side
 * (landscape phones need room for the title and buttons).
 */
export function scanFrameSize(width: number, height: number): number {
  return Math.max(120, Math.round(Math.min(MAX_FRAME, 0.6 * Math.min(width, height))));
}

/**
 * Scans a 2FA setup code for the editor, or with `mode: 'import'` collects the QR codes of a
 * Google Authenticator export and goes on to TotpImport.
 */
const TotpScanScreen: React.FC<Props> = ({ navigation, route }) => {
  const importing = route.params?.mode === 'import';
  const { colors } = useTheme();
  const styles = useStyles();
  const isFocused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const frame = scanFrameSize(width, height);
  const { noteLeavingApp } = useVaultActions();
  const [picking, setPicking] = useState(false);
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const [torch, setTorch] = useState(false);
  const [found, setFound] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const handledRef = useRef(false);
  const lastRejectedRef = useRef<{ data: string; at: number } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const lockedRef = useRef(sessionLocked);
  lockedRef.current = sessionLocked;
  const [progress, setProgress] = useState(importProgress);
  /** Set when an export with several accounts was scanned from the editor. */
  const [exportFound, setExportFound] = useState<{ accounts: number; parts: number } | null>(null);
  /** The review screen takes over the scanned accounts, so leaving must not drop them. */
  const handedOffRef = useRef(false);
  const aliveRef = useRef(true);

  // Leaving the import flow drops what was scanned.
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (importing && !handedOffRef.current) clearImportSession();
    };
  }, [importing]);

  useEffect(() => {
    if (importing) navigation.setOptions({ title: 'Scan export codes' });
  }, [importing, navigation]);

  // The camera never runs behind the lock screen: leave it when the vault locks.
  useEffect(() => {
    if (!sessionLocked) return;
    if (importing) clearImportSession();
    if (navigation.canGoBack()) navigation.goBack();
  }, [sessionLocked, importing, navigation]);

  // Granting the camera in system settings: pick it up when the app comes back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void getPermission().catch(() => undefined);
    });
    return () => sub.remove();
  }, [getPermission]);

  // Scan/paste messages go away on their own.
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), MESSAGE_MS);
    return () => clearTimeout(t);
  }, [message]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  /** Hands a valid otpauth:// URI back to the editor. */
  const accept = useCallback(
    (text: string) => {
      // The camera can read a code while the image picker or clipboard path is finishing.
      if (handledRef.current) return;
      handledRef.current = true;
      haptics.success();
      setMessage(null);
      setFound(true);
      timerRef.current = setTimeout(() => {
        // popTo returns to the existing editor route (state intact) and merges the param.
        navigation.popTo('SecretEditor', { scannedTotp: text }, { merge: true });
      }, 450);
    },
    [navigation],
  );

  const reject = useCallback((data: string, text: string) => {
    const last = lastRejectedRef.current;
    const now = Date.now();
    if (last && last.data === data && now - last.at < 2500) return;
    lastRejectedRef.current = { data, at: now };
    haptics.warning();
    setMessage(text);
  }, []);

  const openReview = useCallback(() => {
    handledRef.current = true;
    handedOffRef.current = true;
    navigation.replace('TotpImport');
  }, [navigation]);

  /**
   * Import mode: adds one scanned code to the session. `picked` (image, clipboard) says so when
   * it was already there; the camera sees the same code many times, so it stays quiet.
   */
  const collect = useCallback(
    (text: string, picked = false) => {
      if (handledRef.current) return;
      let added: 'added' | 'duplicate' | 'otherExport';
      if (isMigrationUri(text)) {
        const payload = parseMigrationUri(text);
        if (!payload) return reject(text, UNREADABLE_EXPORT);
        added = addMigrationPayload(payload);
      } else {
        const params = isTotpSetupUri(text) ? parseTotp(text) : null;
        if (!params) return reject(text, NOT_AN_IMPORT_CODE);
        added = addScannedAccount(params);
      }
      if (added === 'otherExport') {
        return reject(text, 'That code is from a different export. Finish this one, or go back and start again.');
      }
      if (added === 'duplicate') {
        if (picked) setMessage('Already scanned. Show the next code.');
        return;
      }
      haptics.success();
      setMessage(null);
      const next = importProgress();
      setProgress(next);
      if (next.total > 0 && next.scanned === next.total) {
        handledRef.current = true;
        setFound(true);
        timerRef.current = setTimeout(openReview, 450);
      }
    },
    [openReview, reject],
  );

  /** From the editor: an export with one account works like a setup code; more go to the import. */
  const offerExport = useCallback(
    (payload: MigrationPayload) => {
      // Accounts that can't be used are listed by the import, never dropped without a word.
      if (
        payload.batchSize === 1 &&
        payload.accounts.length === 1 &&
        payload.skipped.length === 0
      ) {
        accept(serializeTotp(payload.accounts[0]));
      } else if (payload.batchSize === 1 && payload.accounts.length === 0) {
        reject('', 'That export has no codes Secret Vault can use (counter-based and MD5 codes aren’t supported).');
      } else {
        haptics.warning();
        setMessage(null);
        setExportFound({
          accounts: payload.accounts.length + payload.skipped.length,
          parts: payload.batchSize,
        });
      }
    },
    [accept, reject],
  );

  const handleScanned = useCallback(
    ({ data }: { data: string }) => {
      if (handledRef.current || exportFound) return;
      const text = data.trim();
      // An export is parsed from the raw value: a trailing space can be a "+" the reader mangled.
      if (importing) return collect(isMigrationUri(data) ? data : text);
      if (isTotpSetupUri(text)) return accept(text);
      if (!isMigrationUri(text)) return reject(text, NOT_A_SETUP_CODE);
      const payload = parseMigrationUri(data);
      if (!payload) return reject(text, UNREADABLE_EXPORT);
      offerExport(payload);
    },
    [accept, collect, exportFound, importing, offerExport, reject],
  );

  /** Leaves the editor (it asks first if it has changes) so the import can't be undone by saving it. */
  const startImport = useCallback(() => {
    navigation.dispatch((state) =>
      CommonActions.reset({
        ...state,
        index: 1,
        // No key on the second route: a fresh scanner, so this one unmounts.
        routes: [state.routes[0], { name: 'TotpScan', params: { mode: 'import' } } as (typeof state.routes)[number]],
      }),
    );
  }, [navigation]);

  /** The site's "can't scan? copy this link" otpauth:// URI, from the clipboard. */
  const pasteLink = useCallback(async () => {
    if (handledRef.current) return;
    let text = '';
    try {
      text = (await Clipboard.getStringAsync()).trim();
    } catch {
      text = '';
    }
    if (!aliveRef.current || lockedRef.current) return;
    const exported = isMigrationUri(text) ? parseMigrationUri(text) : null;
    if (isTotpSetupUri(text) || exported) {
      if (importing) collect(text, true);
      else if (exported) offerExport(exported);
      else accept(text);
      // The link holds the 2FA secret: don't leave it on the clipboard.
      try {
        if ((await Clipboard.getStringAsync()).trim() === text) await Clipboard.setStringAsync('');
      } catch {
        // Best effort.
      }
      return;
    }
    haptics.warning();
    setMessage(
      !text
        ? 'The clipboard is empty. Copy the 2FA setup link from the site first.'
        : importing
          ? 'The clipboard doesn’t hold an export link or a 2FA setup link.'
          : 'The clipboard doesn’t hold a 2FA setup link (otpauth://). Copy the link from the site, or enter the key manually.',
    );
  }, [accept, collect, importing, offerExport]);

  /** A screenshot of the QR code (e.g. the site is open in this phone's browser). Read on device. */
  const scanImage = useCallback(async () => {
    if (handledRef.current || picking) return;
    setPicking(true);
    let uri: string | null = null;
    try {
      if (HAS_PHOTO_PICKER) {
        uri = (await pickPhoto())?.uri ?? null;
      } else {
        noteLeavingApp();
        const res = await DocumentPicker.getDocumentAsync({
          type: 'image/*',
          copyToCacheDirectory: true,
        });
        uri = res.canceled ? null : (res.assets[0]?.uri ?? null);
      }
      if (!uri) return;
      const results = await scanFromURLAsync(uri, ['qr']);
      // Locked or closed meanwhile: nothing from the image is kept.
      if (!aliveRef.current || lockedRef.current) return;
      const texts = results.map((r) => r.data.trim());
      if (importing) {
        const usable = texts.filter((t) => isMigrationUri(t) || isTotpSetupUri(t));
        if (usable.length > 0) {
          usable.forEach((t) => collect(t, true));
          return;
        }
      } else {
        const match = texts.find(isTotpSetupUri);
        if (match) {
          accept(match);
          return;
        }
        const exported = texts.map(parseMigrationUri).find((payload) => payload !== null);
        if (exported) {
          offerExport(exported);
          return;
        }
      }
      haptics.warning();
      setMessage(
        results.length > 0
          ? importing
            ? NOT_AN_IMPORT_CODE
            : NOT_A_SETUP_CODE
          : 'No QR code found in that image. Crop the screenshot to the code and try again.',
      );
    } catch {
      haptics.warning();
      setMessage('Couldn’t read that image. Try a screenshot of the QR code.');
    } finally {
      // The picked copy may show a 2FA secret: don't leave it in the cache.
      if (uri) void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
      setPicking(false);
    }
  }, [accept, collect, importing, noteLeavingApp, offerExport, picking]);

  // Opens the editor's manual key field directly (SecretEditor `totpManual` param).
  const enterManually = useCallback(() => {
    navigation.popTo('SecretEditor', { totpManual: true }, { merge: true });
  }, [navigation]);

  const altActions = (
    <View style={styles.altRow}>
      <Button
        title="Paste link"
        icon="clipboard-outline"
        variant="secondary"
        onPress={() => void pasteLink()}
        disabled={found}
        accessibilityLabel="Paste 2FA setup link"
        accessibilityHint="Reads an otpauth:// link from the clipboard"
        style={styles.altButton}
      />
      <Button
        title="From image"
        icon="image-outline"
        variant="secondary"
        onPress={() => void scanImage()}
        loading={picking}
        disabled={found || picking}
        accessibilityLabel="Scan QR code from an image"
        accessibilityHint="Pick a screenshot of the QR code"
        style={styles.altButton}
      />
    </View>
  );

  const collected = importing && (progress.accounts > 0 || progress.scanned > 0);
  const progressTitle =
    progress.total > 0 ? `${progress.scanned} of ${progress.total} scanned` : `${plural(progress.accounts, 'account')} scanned`;
  const continueButton =
    collected && !found ? (
      <Button
        title={progress.accounts > 0 ? `Continue with ${plural(progress.accounts, 'account')}` : 'Continue'}
        icon="arrow-forward"
        onPress={openReview}
        fullWidth
      />
    ) : null;

  // Over the camera everything is dark; the camera-permission screen follows the app theme.
  const exportPrompt = exportFound ? (
    <View
      style={[styles.exportCard, permission?.granted && styles.exportCardOnCamera]}
      accessibilityLiveRegion="polite"
    >
      <Text style={[styles.exportTitle, permission?.granted && styles.exportTitleOnCamera]}>
        Google Authenticator export
      </Text>
      <Text style={[styles.exportBody, permission?.granted && styles.exportBodyOnCamera]}>
        {exportFound.parts > 1
          ? `This is one of ${exportFound.parts} codes of an export.`
          : `This code holds ${plural(exportFound.accounts, 'account')}.`}{' '}
        Import them all instead, then scan it once more.
      </Text>
      <Button title="Import accounts" icon="download-outline" onPress={startImport} fullWidth />
      <Button title="Scan something else" variant="tertiary" onPress={() => setExportFound(null)} fullWidth />
    </View>
  ) : null;

  if (!permission) {
    return <View style={styles.camera} />;
  }

  if (!permission.granted) {
    return (
      <ScrollView style={styles.permissionScreen} contentContainerStyle={styles.permissionContent}>
        <EmptyState
          icon="camera-outline"
          title={permission.canAskAgain ? 'Allow camera access' : 'Camera access is off'}
          body={
            permission.canAskAgain
              ? 'Secret Vault uses the camera only to read a 2FA setup QR code. Nothing is recorded or saved.'
              : 'Turn on the camera for Secret Vault in your phone’s settings to scan 2FA QR codes. It’s used only to read the code; nothing is recorded or saved.'
          }
        >
          {permission.canAskAgain ? (
            <Button title="Allow camera" icon="camera" onPress={() => void requestPermission()} size="lg" fullWidth />
          ) : (
            <Button
              title="Open settings"
              icon="settings-outline"
              onPress={() => {
                // A deliberate trip to settings: lock grace, so the scanner isn't closed on return.
                noteLeavingApp();
                void Linking.openSettings();
              }}
              size="lg"
              fullWidth
            />
          )}
          {collected ? (
            <Text style={styles.progressText} accessibilityLiveRegion="polite">
              {progressTitle}
            </Text>
          ) : null}
          {exportPrompt ?? altActions}
          {message ? (
            <View style={styles.error} accessibilityLiveRegion="polite">
              <Ionicons name="alert-circle" size={18} color={colors.error} />
              <Text style={styles.errorText}>{message}</Text>
            </View>
          ) : null}
          {continueButton}
          {importing ? null : (
            <Button title="Enter key manually" variant="tertiary" onPress={enterManually} fullWidth />
          )}
        </EmptyState>
      </ScrollView>
    );
  }

  const frameColor = found ? onCamera.accent : ON_CAMERA_TEXT;

  const heading = (
    <>
      <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
        {found
          ? 'Found it'
          : !importing
            ? 'Point at the 2FA QR code'
            : collected
              ? progressTitle
              : 'Scan the export codes'}
      </Text>
      <Text style={styles.subtitle}>
        {!importing
          ? found
            ? 'Adding the code to your entry…'
            : 'The site shows it when you turn on two-factor authentication.'
          : found
            ? 'Opening the list…'
            : collected
              ? 'Tap Next in Google Authenticator and scan the following code.'
              : 'In Google Authenticator: Transfer accounts, then Export accounts.'}
      </Text>
    </>
  );

  const controls = (
    <>
      {message ? (
        <View style={styles.cameraError} accessibilityLiveRegion="polite">
          <Ionicons name="alert-circle" size={18} color={onCamera.error} />
          <Text style={styles.cameraErrorText}>{message}</Text>
        </View>
      ) : null}
      {exportPrompt ?? (
        <>
          {continueButton}
          {altActions}
          <View style={styles.manualRow}>
            {importing ? null : (
              <Button title="Enter key manually" icon="create-outline" variant="tertiary" onPress={enterManually} />
            )}
            <IconButton
              name={torch ? 'flashlight' : 'flashlight-outline'}
              label="Torch"
              selected={torch}
              color={ON_CAMERA_TEXT}
              onPress={() => setTorch((t) => !t)}
            />
          </View>
        </>
      )}
    </>
  );

  const frameView = (
    <View style={[styles.frame, { width: frame, height: frame }]} accessible accessibilityLabel="Scanning area">
      <Corners color={frameColor} />
      {found ? (
        <View style={styles.foundBadge}>
          <Ionicons name="checkmark-circle" size={64} color={onCamera.accent} />
        </View>
      ) : null}
    </View>
  );

  return (
    // Buttons over the preview use the dark theme so they read on the dark camera image.
    <ForcedTheme scheme="dark">
      <View style={styles.camera}>
        {isFocused && !sessionLocked ? (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleScanned}
            enableTorch={torch}
            onMountError={() =>
              setMessage('Couldn’t start the camera. Close other apps using it, or paste the link.')
            }
          />
        ) : null}
        {landscape ? (
          // Landscape: title on the left of the window, actions on the right.
          <View style={[StyleSheet.absoluteFill, styles.row]} pointerEvents="box-none">
            <View style={[styles.dim, styles.side, { paddingLeft: Math.max(insets.left, 16) + 8 }]}>{heading}</View>
            <View style={{ width: frame }}>
              <View style={styles.dim} />
              {frameView}
              <View style={styles.dim} />
            </View>
            <View
              style={[
                styles.dim,
                styles.side,
                {
                  paddingRight: Math.max(insets.right, 16) + 8,
                  paddingBottom: Math.max(insets.bottom, 8),
                },
              ]}
            >
              {controls}
            </View>
          </View>
        ) : (
          <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
            <View style={[styles.dim, styles.top]}>{heading}</View>
            <View style={[styles.row, { height: frame }]}>
              <View style={styles.dim} />
              {frameView}
              <View style={styles.dim} />
            </View>
            <View style={[styles.dim, styles.bottom, { paddingBottom: Math.max(insets.bottom, 16) + 8 }]}>
              {controls}
            </View>
          </View>
        )}
      </View>
    </ForcedTheme>
  );
};

export default TotpScanScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  camera: { flex: 1, backgroundColor: '#000' },
  permissionScreen: { flex: 1, backgroundColor: colors.background },
  permissionContent: { flexGrow: 1, justifyContent: 'center' },
  dim: { flex: 1, backgroundColor: onCamera.scrim },
  top: {
    justifyContent: 'flex-end',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingBottom: 24,
    gap: 6,
  },
  row: { flexDirection: 'row' },
  frame: { alignItems: 'center', justifyContent: 'center' },
  side: {
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
    gap: 12,
  },
  bottom: {
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingHorizontal: 24,
    gap: 12,
  },
  altRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
    alignSelf: 'stretch',
  },
  manualRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  altButton: { flexGrow: 1, flexBasis: 140 },
  exportCard: {
    alignSelf: 'stretch',
    gap: 8,
    padding: 16,
    borderRadius: radii.md,
    backgroundColor: colors.surface,
  },
  exportTitle: textStyles.headline,
  exportBody: { ...textStyles.subhead, color: colors.textMuted },
  exportCardOnCamera: { backgroundColor: onCamera.surface },
  exportTitleOnCamera: { color: onCamera.text },
  exportBodyOnCamera: { color: onCamera.textMuted },
  progressText: { ...textStyles.headline, textAlign: 'center' },
  title: {
    ...themes.dark.textStyles.headline,
    color: ON_CAMERA_TEXT,
    textAlign: 'center',
  },
  subtitle: {
    ...themes.dark.textStyles.subhead,
    color: 'rgba(255,255,255,0.8)',
    textAlign: 'center',
    maxWidth: 320,
  },
  corner: { position: 'absolute', width: CORNER, height: CORNER },
  topLeft: {
    top: 0,
    left: 0,
    borderTopWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderTopLeftRadius: radii.md,
  },
  topRight: {
    top: 0,
    right: 0,
    borderTopWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderTopRightRadius: radii.md,
  },
  bottomLeft: {
    bottom: 0,
    left: 0,
    borderBottomWidth: CORNER_WIDTH,
    borderLeftWidth: CORNER_WIDTH,
    borderBottomLeftRadius: radii.md,
  },
  bottomRight: {
    bottom: 0,
    right: 0,
    borderBottomWidth: CORNER_WIDTH,
    borderRightWidth: CORNER_WIDTH,
    borderBottomRightRadius: radii.md,
  },
  foundBadge: {
    width: 104,
    height: 104,
    borderRadius: 52,
    backgroundColor: 'rgba(6,17,31,0.7)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  error: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: colors.errorBg,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  errorText: {
    ...textStyles.footnote,
    color: colors.error,
    fontWeight: '600',
    flexShrink: 1,
  },
  cameraError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: onCamera.errorBg,
    borderColor: onCamera.dangerBorder,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  cameraErrorText: {
    ...themes.dark.textStyles.footnote,
    color: onCamera.error,
    fontWeight: '600',
    flexShrink: 1,
  },
}));
