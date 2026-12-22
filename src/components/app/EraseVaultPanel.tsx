import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theming';
import { useVaultActions } from '../../vault/VaultProvider';
import { Button, TextField } from '../ui';

const WORD = 'ERASE';

/** On the lock screen itself, not in a sheet: sheets never open while the vault is locked. */
const EraseVaultPanel: React.FC<{ unreadable: boolean; onCancel: () => void }> = ({
  unreadable,
  onCancel,
}) => {
  const { textStyles } = useTheme();
  const { eraseVault } = useVaultActions();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const confirmed = typed.trim().toUpperCase() === WORD;

  const erase = async () => {
    if (!confirmed || busy) return;
    setBusy(true);
    try {
      await eraseVault();
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.panel}>
      <Text style={textStyles.body}>
        {unreadable ? 'Restart your iPhone first, that may fix this. ' : ''}
        Erasing deletes every entry, file and setting in Secret Vault. It can’t be undone.
      </Text>
      <Text style={textStyles.body}>
        Backup files stay where you saved them. Afterwards you can restore one with its own password.
      </Text>
      <TextField
        label={`Type ${WORD} to confirm`}
        value={typed}
        onChangeText={setTyped}
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        editable={!busy}
      />
      <Button
        title="Erase this vault"
        icon="trash-outline"
        variant="destructive"
        size="lg"
        fullWidth
        loading={busy}
        disabled={!confirmed || busy}
        onPress={() => void erase()}
      />
      <Button title="Cancel" variant="tertiary" fullWidth disabled={busy} onPress={onCancel} />
    </View>
  );
};

export default EraseVaultPanel;

const styles = StyleSheet.create({ panel: { alignSelf: 'stretch', gap: 12 } });
