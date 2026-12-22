import React, { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';
import { useVaultPasswordEntry } from './app/useVaultPasswordEntry';
import { Button, Sheet, TextField } from './ui';

/**
 * Asks for the vault password when an action needs it and biometrics are off or were cancelled.
 * Closing it cancels that action. The locked app uses the field on the lock screen instead.
 */
const VaultPasswordPrompt: React.FC = () => {
  const request = useVaultState((s) => s.passwordRequest);
  const { submitVaultPassword, cancelPasswordRequest } = useVaultActions();
  const { value, setValue, busy, waiting, error, onSubmit, reset } =
    useVaultPasswordEntry(submitVaultPassword);

  const close = useCallback(() => {
    reset();
    cancelPasswordRequest();
  }, [cancelPasswordRequest, reset]);

  return (
    <Sheet
      visible={!!request}
      onClose={close}
      title="Enter your vault password"
      subtitle={request?.message}
    >
      <View style={styles.body}>
        <TextField
          label="Vault password"
          value={value}
          onChangeText={setValue}
          secureToggle
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          returnKeyType="done"
          onSubmitEditing={() => void onSubmit()}
          error={error}
        />
        <Button
          title="Continue"
          size="lg"
          fullWidth
          loading={busy}
          disabled={busy || waiting || value.length === 0}
          onPress={() => void onSubmit()}
        />
      </View>
    </Sheet>
  );
};

export default VaultPasswordPrompt;

const styles = StyleSheet.create({ body: { gap: 16, paddingTop: 4, paddingBottom: 8 } });
