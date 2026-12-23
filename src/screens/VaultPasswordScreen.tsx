import React, { useCallback, useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import StrengthMeter from '../components/app/StrengthMeter';
import { useVaultPasswordEntry } from '../components/app/useVaultPasswordEntry';
import { Button, Callout, haptics, ListRow, Section, Sheet, TextField } from '../components/ui';
import { layout } from '../theme';
import type { VaultPasswordResult } from '../types';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import { MIN_VAULT_PASSWORD_LENGTH } from '../vault/vaultGateLogic';

/** What the "enter your current password" sheet is confirming. */
type Confirming = 'change' | 'remove' | 'biometrics';

const CONFIRM_TEXT: Record<Confirming, { title: string; subtitle: string; button: string }> = {
  change: {
    title: 'Current vault password',
    subtitle: 'Enter it to switch to the new one.',
    button: 'Change password',
  },
  remove: {
    title: 'Turn off vault password?',
    subtitle:
      Platform.OS === 'ios'
        ? 'Your phone’s passcode will open the vault again.'
        : 'Your phone’s PIN, pattern or password will open the vault again.',
    button: 'Turn off',
  },
  biometrics: {
    title: 'Confirm it’s you',
    subtitle: 'Every fingerprint or face saved on this phone right now will open the vault.',
    button: 'Continue',
  },
};

const PASSWORD_INPUT = {
  secureToggle: true,
  autoCapitalize: 'none',
  autoCorrect: false,
  autoComplete: 'off',
  importantForAutofill: 'no',
} as const;

/** Settings → Security → Vault password (docs/VAULT_PASSWORD.md). */
const VaultPasswordScreen: React.FC = () => {
  const gate = useVaultState((s) => s.vaultGate);
  const lockVersion = useVaultState((s) => s.lockVersion);
  const autofillEnabled = useVaultState((s) => s.settings.autofillEnabled);
  const { setVaultPassword, removeVaultPassword, setVaultBiometrics, showStatusMessage } =
    useVaultActions();
  const isOn = gate.password !== 'off';

  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [changing, setChanging] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState<Confirming | null>(null);

  const clear = useCallback(() => {
    setNext('');
    setRepeat('');
    setChanging(false);
    setConfirming(null);
  }, []);
  // Typed passwords never survive a lock.
  useEffect(() => clear(), [lockVersion, clear]);

  const tooShort = next.length > 0 && next.length < MIN_VAULT_PASSWORD_LENGTH;
  const mismatch = repeat.length > 0 && !next.startsWith(repeat);
  const valid = next.length >= MIN_VAULT_PASSWORD_LENGTH && next === repeat;

  const done = useCallback(
    (text: string, { warning }: VaultPasswordResult) => {
      if (warning) haptics.warning();
      else haptics.success();
      clear();
      showStatusMessage(warning ? { tone: 'error', text: warning } : { tone: 'success', text });
    },
    [clear, showStatusMessage],
  );

  const setFirst = useCallback(async () => {
    if (!valid || saving) return;
    setSaving(true);
    const result = await setVaultPassword(next);
    setSaving(false);
    if (result.ok) done('Vault password set.', result);
  }, [done, next, saving, setVaultPassword, valid]);

  const submitCurrent = useCallback(
    async (current: string): Promise<VaultPasswordResult> => {
      if (confirming === 'change') return setVaultPassword(next, current);
      if (confirming === 'remove') return removeVaultPassword(current);
      return setVaultBiometrics(true, current);
    },
    [confirming, next, removeVaultPassword, setVaultBiometrics, setVaultPassword],
  );
  const onAccepted = useCallback(
    (result: VaultPasswordResult) => {
      if (confirming === 'change') done('Vault password changed.', result);
      else if (confirming === 'remove') done('Vault password turned off.', result);
      else done('Fingerprint or face unlock is on.', result);
    },
    [confirming, done],
  );
  const current = useVaultPasswordEntry(submitCurrent, onAccepted);
  const { reset: resetCurrent, busy: checking } = current;
  const closeSheet = useCallback(() => {
    // Closing can't stop a change that is already being made, so it must not look like it did.
    if (checking) return;
    resetCurrent();
    setConfirming(null);
  }, [checking, resetCurrent]);
  const turnOffBiometrics = useCallback(async () => {
    const { warning } = await setVaultBiometrics(false);
    if (warning) showStatusMessage({ tone: 'error', text: warning });
  }, [setVaultBiometrics, showStatusMessage]);

  const form = (
    <View style={styles.form}>
      <TextField
        label={isOn ? 'New vault password' : 'Vault password'}
        value={next}
        onChangeText={setNext}
        helper="A password or a longer PIN. Don’t reuse your phone’s PIN."
        error={tooShort ? `Use at least ${MIN_VAULT_PASSWORD_LENGTH} characters.` : null}
        {...PASSWORD_INPUT}
      />
      {next.length > 0 ? <StrengthMeter password={next} /> : null}
      <TextField
        label="Repeat it"
        value={repeat}
        onChangeText={setRepeat}
        error={mismatch ? 'Passwords don’t match.' : null}
        {...PASSWORD_INPUT}
      />
      <Button
        title={isOn ? 'Change password' : 'Set vault password'}
        size="lg"
        fullWidth
        loading={saving}
        disabled={!valid || saving}
        onPress={() => (isOn ? setConfirming('change') : void setFirst())}
      />
    </View>
  );

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      {isOn ? (
        <>
          <Section
            title="Vault password"
            footer={
              gate.biometrics === 'changed'
                ? 'The fingerprints or faces on this phone changed, so only your password works. Turn this on again if the change was yours.'
                : 'Only the fingerprints and faces saved on this phone when you turn this on will work. If one is added later, Secret Vault asks for your password.'
            }
          >
            <ListRow
              icon="finger-print-outline"
              title="Unlock with fingerprint or face"
              subtitle={
                gate.biometricsAvailable
                  ? undefined
                  : 'Set up a fingerprint or face in your phone’s settings to use this.'
              }
              switchValue={gate.biometrics === 'on'}
              disabled={!gate.biometricsAvailable && gate.biometrics !== 'on'}
              onSwitchChange={(on) =>
                on ? setConfirming('biometrics') : void turnOffBiometrics()
              }
            />
            <ListRow
              icon="key-outline"
              title="Change password"
              chevron={false}
              onPress={() => setChanging((open) => !open)}
            />
            <ListRow
              icon="lock-open-outline"
              title="Turn off vault password"
              destructive
              chevron={false}
              onPress={() => setConfirming('remove')}
            />
          </Section>
          {changing ? form : null}
        </>
      ) : (
        <>
          <Callout
            tone="warning"
            title="There’s no way to reset it"
            body="If you forget it and can’t use your fingerprint or face, only a backup brings your entries back. Make sure you have one first."
          />
          {form}
          <Section
            title="What changes"
            footer={
              Platform.OS === 'ios' && autofillEnabled
                ? 'AutoFill turns off while a vault password is set, because iPhone would accept your passcode instead.'
                : 'It’s separate from your backup password and isn’t included in backups.'
            }
          >
            <ListRow
              icon="lock-closed-outline"
              title="Your phone’s PIN won’t open the vault"
              subtitle="Unlocking, showing and copying ask for this password, or your fingerprint or face if you allow it."
              subtitleLines={3}
            />
            {Platform.OS === 'android' ? (
              <ListRow
                icon="create-outline"
                title="Autofill asks for it too"
                subtitle="Filling logins and using passkeys in other apps follows the same rule."
                subtitleLines={3}
              />
            ) : null}
          </Section>
        </>
      )}

      <Sheet
        visible={confirming !== null}
        onClose={closeSheet}
        title={confirming ? CONFIRM_TEXT[confirming].title : undefined}
        subtitle={confirming ? CONFIRM_TEXT[confirming].subtitle : undefined}
      >
        <View style={styles.form}>
          <TextField
            label="Current vault password"
            value={current.value}
            onChangeText={current.setValue}
            autoFocus
            returnKeyType="done"
            onSubmitEditing={() => void current.onSubmit()}
            error={current.error}
            {...PASSWORD_INPUT}
          />
          <Button
            title={confirming ? CONFIRM_TEXT[confirming].button : ''}
            variant={confirming === 'remove' ? 'destructive' : 'primary'}
            size="lg"
            fullWidth
            loading={current.busy}
            disabled={current.busy || current.waiting || current.value.length === 0}
            onPress={() => void current.onSubmit()}
          />
        </View>
      </Sheet>
    </ScrollView>
  );
};

export default VaultPasswordScreen;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    padding: layout.gutter,
    paddingBottom: 48,
    gap: layout.sectionGap,
  },
  form: { gap: 16, paddingBottom: 8 },
});
