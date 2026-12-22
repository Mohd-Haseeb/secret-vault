import Ionicons from '@expo/vector-icons/Ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  KeyboardAvoidingView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { makeStyles, useTheme } from '../theming';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import type { VaultGateStatus } from '../types';
import EraseVaultPanel from './app/EraseVaultPanel';
import { useVaultPasswordEntry } from './app/useVaultPasswordEntry';
import { Button, TextField } from './ui';
import { dur, motion, useReducedMotion } from './ui/motion';

/**
 * Opaque full-screen cover while the vault loads or is locked. The auto
 * prompt on cold start / return to foreground lives in VaultProvider; this
 * only offers the manual "Unlock" button.
 */
const VaultLockOverlay: React.FC = () => {
  const styles = useStyles();
  const { unlockVault, clearStatusMessage } = useVaultActions();
  const statusMessage = useVaultState((s) => s.statusMessage);
  const isLoading = useVaultState((s) => s.isLoading);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const supportsRuntimeDeviceAuth = useVaultState((s) => s.supportsRuntimeDeviceAuth);
  const vaultGate = useVaultState((s) => s.vaultGate);
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const covering = isLoading || sessionLocked;
  const fade = useRef(new Animated.Value(1)).current;
  const [fading, setFading] = useState(false);
  const wasCovering = useRef(covering);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  // A failed attempt leaves an error status; a cancel leaves none (cleared on press).
  const failure = covering && statusMessage?.tone === 'error' ? statusMessage.text : null;

  const onUnlock = () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    clearStatusMessage();
    void unlockVault().finally(() => {
      busyRef.current = false;
      setBusy(false);
    });
  };

  useEffect(() => {
    if (covering) {
      // SECURITY: locking covers content instantly; never fade in over secrets.
      fade.stopAnimation();
      fade.setValue(1);
      setFading(false);
      wasCovering.current = true;
      return;
    }
    if (!wasCovering.current) return;
    wasCovering.current = false;
    setFading(true);
    Animated.timing(fade, {
      toValue: 0,
      duration: dur(motion.duration.medium, reduced),
      easing: motion.easing.standard,
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) {
        setFading(false);
        fade.setValue(1);
      }
    });
  }, [covering, fade, reduced]);

  if (!covering && !fading) {
    return null;
  }

  return (
    <Animated.View
      pointerEvents={covering ? 'auto' : 'none'}
      style={[
        styles.overlay,
        { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 16 },
        // Always fully opaque while covering; only the unlock fade is animated.
        { opacity: covering ? 1 : fade },
      ]}
      // iOS only; on Android App.tsx hides the content behind from TalkBack.
      accessibilityViewIsModal={covering}
    >
      <OverlayBody
        isLoading={isLoading}
        supportsRuntimeDeviceAuth={supportsRuntimeDeviceAuth}
        vaultGate={vaultGate}
        fade={fade}
        covering={covering}
        onUnlock={onUnlock}
        busy={busy}
        failure={failure}
      />
    </Animated.View>
  );
};

type BodyProps = {
  isLoading: boolean;
  supportsRuntimeDeviceAuth: boolean;
  vaultGate: VaultGateStatus;
  fade: Animated.Value;
  covering: boolean;
  onUnlock: () => void;
  busy: boolean;
  failure: string | null;
};

const OverlayBody: React.FC<BodyProps> = ({
  isLoading,
  supportsRuntimeDeviceAuth,
  vaultGate,
  fade,
  covering,
  onUnlock,
  busy,
  failure,
}) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  const withPassword = vaultGate.password === 'on';
  const [eraseOpen, setEraseOpen] = useState(false);
  const erasing = eraseOpen && covering && vaultGate.eraseOffered;
  const subtitle = erasing
    ? 'There’s no way to reset a vault password, but you can start over.'
    : withPassword
      ? vaultGate.biometrics === 'changed'
        ? 'The fingerprints or faces on this phone changed. Enter your vault password.'
        : vaultGate.biometrics === 'on'
          ? 'Unlock with your fingerprint or face, or your vault password'
          : 'Enter your vault password'
      : vaultGate.password === 'unreadable'
        ? 'Your vault password couldn’t be read, so the vault stays locked. Your entries are still stored.'
        : supportsRuntimeDeviceAuth
          ? 'Unlock with your fingerprint, face or screen lock'
          : 'Device authentication is not available. Unlock only dismisses the privacy screen.';
  return (
    <>
      {isLoading ? (
        <ActivityIndicator size="large" color={colors.accent} accessibilityLabel="Loading vault" />
      ) : (
        <KeyboardAvoidingView behavior="padding" style={styles.keyboard}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.content}
          showsVerticalScrollIndicator={false}
          bounces={false}
          keyboardShouldPersistTaps="handled"
        >
          <View style={styles.spacer} />
          <Animated.View
            style={[
              styles.ring,
              covering
                ? null
                : { transform: [{ scale: fade.interpolate({ inputRange: [0, 1], outputRange: [1.15, 1] }) }] },
            ]}
          >
            <Ionicons name={covering ? 'lock-closed' : 'lock-open'} size={36} color={colors.accent} />
          </Animated.View>
          <Text style={[textStyles.title, styles.center]} accessibilityRole="header">
            {erasing ? 'Erase this vault?' : 'Secret Vault is locked'}
          </Text>
          <Text style={[textStyles.subhead, styles.center, styles.subtitle]}>
            {subtitle}
          </Text>
          <View style={styles.spacer} />
          {/* Polite live region: a failed unlock must be heard and seen. */}
          <View accessibilityLiveRegion="polite" style={styles.failureBox}>
            {failure ? (
              <Text style={[textStyles.footnote, styles.failure, styles.center]}>{failure}</Text>
            ) : null}
          </View>
          {/* Bottom, in the thumb zone. */}
          {erasing ? (
            <EraseVaultPanel
              unreadable={vaultGate.password === 'unreadable'}
              onCancel={() => setEraseOpen(false)}
            />
          ) : withPassword ? (
            <PasswordUnlock
              canUseBiometrics={vaultGate.biometrics === 'on'}
              onBiometrics={onUnlock}
              busy={busy}
            />
          ) : (
            <Button
              title={failure ? 'Try again' : 'Unlock'}
              loading={busy}
              disabled={busy}
              icon="lock-open-outline"
              size="lg"
              fullWidth
              onPress={onUnlock}
              accessibilityLabel={failure ? 'Try again' : 'Unlock'}
            />
          )}
          {vaultGate.eraseOffered && !erasing ? (
            <Button
              title={withPassword ? 'Forgot your password?' : 'Start over'}
              variant="tertiary"
              fullWidth
              disabled={busy}
              onPress={() => setEraseOpen(true)}
            />
          ) : null}
          <View style={styles.footnoteRow}>
            <Ionicons name="phone-portrait-outline" size={14} color={colors.textFaint} />
            <Text style={textStyles.footnote}>Your vault stays on this device.</Text>
          </View>
        </ScrollView>
        </KeyboardAvoidingView>
      )}
    </>
  );
};

/** The vault password on the lock screen; biometrics, when on, stay one tap away. */
const PasswordUnlock: React.FC<{
  canUseBiometrics: boolean;
  onBiometrics: () => void;
  busy: boolean;
}> = ({ canUseBiometrics, onBiometrics, busy }) => {
  const styles = useStyles();
  const { submitVaultPassword } = useVaultActions();
  const entry = useVaultPasswordEntry(submitVaultPassword);
  return (
    <View style={styles.password}>
      <TextField
        label="Vault password"
        value={entry.value}
        onChangeText={entry.setValue}
        secureToggle
        // With biometrics on, their prompt opens first; a keyboard behind it would only flicker.
        autoFocus={!canUseBiometrics}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        returnKeyType="done"
        onSubmitEditing={() => void entry.onSubmit()}
        error={entry.error}
      />
      <Button
        title="Unlock"
        icon="lock-open-outline"
        size="lg"
        fullWidth
        loading={entry.busy}
        disabled={entry.busy || entry.waiting || entry.value.length === 0}
        onPress={() => void entry.onSubmit()}
      />
      {canUseBiometrics ? (
        <Button
          title="Use fingerprint or face"
          icon="finger-print-outline"
          variant="tertiary"
          fullWidth
          disabled={busy || entry.busy}
          onPress={onBiometrics}
        />
      ) : null}
    </View>
  );
};

export default VaultLockOverlay;

const useStyles = makeStyles(({ colors }) => ({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  scroll: { flex: 1, width: '100%', maxWidth: 360 },
  keyboard: { flex: 1, width: '100%', alignItems: 'center' },
  password: { alignSelf: 'stretch', gap: 12 },
  content: { flexGrow: 1, width: '100%', alignItems: 'center', paddingBottom: 24 },
  failureBox: { alignSelf: 'stretch', minHeight: 20, marginBottom: 12 },
  failure: { color: colors.error },
  spacer: { flex: 1 },
  ring: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentTint,
    borderWidth: 1.5,
    borderColor: colors.accentTintBorder,
    marginBottom: 24,
  },
  center: { textAlign: 'center' },
  subtitle: { marginTop: 8, maxWidth: 300 },
  footnoteRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 20 },
}));
