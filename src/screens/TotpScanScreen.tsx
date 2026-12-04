import Ionicons from '@expo/vector-icons/Ionicons';
import { useIsFocused } from '@react-navigation/native';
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
import { parseTotp } from '../vault/vaultHelpers';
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

const TotpScanScreen: React.FC<Props> = ({ navigation }) => {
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

  // The camera never runs behind the lock screen, and on iOS this screen is a
  // modal that would draw above the lock overlay: leave it when the vault locks.
  useEffect(() => {
    if (sessionLocked && navigation.canGoBack()) navigation.goBack();
  }, [sessionLocked, navigation]);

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

  const handleScanned = useCallback(
    ({ data }: { data: string }) => {
      if (handledRef.current) return;
      const text = data.trim();
      if (!isTotpSetupUri(text)) {
        const last = lastRejectedRef.current;
        const now = Date.now();
        if (last && last.data === text && now - last.at < 2500) return;
        lastRejectedRef.current = { data: text, at: now };
        haptics.warning();
        setMessage('That QR code is not a 2FA (TOTP) setup code.');
        return;
      }
      accept(text);
    },
    [accept],
  );

  /** The site's "can't scan? copy this link" otpauth:// URI, from the clipboard. */
  const pasteLink = useCallback(async () => {
    if (handledRef.current) return;
    let text = '';
    try {
      text = (await Clipboard.getStringAsync()).trim();
    } catch {
      text = '';
    }
    if (isTotpSetupUri(text)) {
      accept(text);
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
      text
        ? 'The clipboard doesn’t hold a 2FA setup link (otpauth://). Copy the link from the site, or enter the key manually.'
        : 'The clipboard is empty. Copy the 2FA setup link from the site first.',
    );
  }, [accept]);

  /** A screenshot of the QR code (e.g. the site is open in this phone's browser). Read on device. */
  const scanImage = useCallback(async () => {
    if (handledRef.current || picking) return;
    setPicking(true);
    let uri: string | null = null;
    try {
      noteLeavingApp();
      const res = await DocumentPicker.getDocumentAsync({
        type: 'image/*',
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets[0]) return;
      uri = res.assets[0].uri;
      const results = await scanFromURLAsync(uri, ['qr']);
      const match = results.map((r) => r.data.trim()).find(isTotpSetupUri);
      if (match) {
        accept(match);
        return;
      }
      haptics.warning();
      setMessage(
        results.length > 0
          ? 'That QR code is not a 2FA (TOTP) setup code.'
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
  }, [accept, noteLeavingApp, picking]);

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
          {altActions}
          {message ? (
            <View style={styles.error} accessibilityLiveRegion="polite">
              <Ionicons name="alert-circle" size={18} color={colors.error} />
              <Text style={styles.errorText}>{message}</Text>
            </View>
          ) : null}
          <Button title="Enter key manually" variant="tertiary" onPress={enterManually} fullWidth />
        </EmptyState>
      </ScrollView>
    );
  }

  const frameColor = found ? onCamera.accent : ON_CAMERA_TEXT;

  const heading = (
    <>
      <Text style={styles.title} accessibilityRole="header" accessibilityLiveRegion="polite">
        {found ? 'Found it' : 'Point at the 2FA QR code'}
      </Text>
      <Text style={styles.subtitle}>
        {found ? 'Adding the code to your entry…' : 'The site shows it when you turn on two-factor authentication.'}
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
      {altActions}
      <View style={styles.manualRow}>
        <Button title="Enter key manually" icon="create-outline" variant="tertiary" onPress={enterManually} />
        <IconButton
          name={torch ? 'flashlight' : 'flashlight-outline'}
          label="Torch"
          selected={torch}
          color={ON_CAMERA_TEXT}
          onPress={() => setTorch((t) => !t)}
        />
      </View>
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
