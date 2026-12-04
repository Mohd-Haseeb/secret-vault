import { useNavigation } from '@react-navigation/native';
import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { IndexRecoveryInfo, inspectIndexForRecovery } from '../../storage/vaultStorage';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { useVaultActions } from '../../vault/VaultProvider';
import { Button, Callout, haptics, useConfirm } from '../ui';

/**
 * Guided repair when the vault's list (the metadata index) is damaged. Shown
 * under the load error; it only appears when the stored index is readable but
 * malformed (or missing while a good copy exists), so a passing Keystore hiccup never offers to "repair" anything.
 * Every option asks for device auth first and keeps the damaged index aside.
 */
const IndexRecoveryCard: React.FC = () => {
  const { textStyles } = useTheme();
  const styles = useStyles();
  const navigation = useNavigation<{ navigate: (route: 'Backup', params: { section: 'restore' }) => void }>();
  const { recoverVaultIndex, scanOrphanedSecrets, recoverOrphanedSecrets } = useVaultActions();
  const confirmAction = useConfirm();
  const [info, setInfo] = useState<IndexRecoveryInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [orphanCount, setOrphanCount] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void inspectIndexForRecovery().then((result) => {
      if (!cancelled) setInfo(result);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const run = useCallback(
    async (option: 'previous' | 'empty' | 'backup') => {
      setBusy(true);
      try {
        const ok = await recoverVaultIndex(option);
        if (ok && option === 'backup') {
          navigation.navigate('Backup', { section: 'restore' });
          return;
        }
        if (ok) {
          const found = await scanOrphanedSecrets();
          if (typeof found === 'number' && found > 0) setOrphanCount(found);
        }
      } finally {
        setBusy(false);
      }
    },
    [navigation, recoverVaultIndex, scanOrphanedSecrets],
  );

  const handleRecoverOrphans = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const recovered = await recoverOrphanedSecrets();
      if (typeof recovered === 'number' && recovered > 0) {
        haptics.success();
        const remaining = await scanOrphanedSecrets();
        setOrphanCount(typeof remaining === 'number' && remaining > 0 ? remaining : 0);
      }
    } finally {
      setBusy(false);
    }
  }, [busy, recoverOrphanedSecrets, scanOrphanedSecrets]);

  if (orphanCount > 0 && (!info || (info.state !== 'corrupt' && info.state !== 'missing'))) {
    return (
      <Callout
        tone="info"
        title={`Found ${orphanCount} unindexed ${orphanCount === 1 ? 'secret' : 'secrets'} from an earlier repair`}
        body="These secrets are still stored on this device and can be added back to your vault."
        actionLabel={busy ? 'Recovering…' : 'Recover entries'}
        onAction={() => void handleRecoverOrphans()}
      />
    );
  }

  if (!info || (info.state !== 'corrupt' && info.state !== 'missing')) return null;
  const missing = info.state === 'missing';

  const confirm = (title: string, message: string, action: string, option: 'previous' | 'empty' | 'backup', destructive = false) =>
    confirmAction({ title, message, confirmText: action, destructive, onConfirm: () => void run(option) });

  return (
    <View style={styles.card}>
      <Text style={textStyles.headline}>Repair your vault</Text>
      <Text style={[textStyles.subhead, styles.soft]}>
        {missing
          ? 'The list of your entries is missing. The secrets themselves are still stored on this device, and a last good copy of the list exists. Starting over keeps that copy aside.'
          : 'The list of your entries is damaged. The secrets themselves are still stored on this device. Each option keeps the damaged list aside instead of deleting it.'}
      </Text>

      {info.hasPreviousCopy ? (
        <View style={styles.option}>
          <Text style={[textStyles.subhead, styles.soft]}>
            Go back to the last good copy ({info.previousCopyEntries}{' '}
            {info.previousCopyEntries === 1 ? 'entry' : 'entries'}). Anything saved after that copy won’t be listed.
          </Text>
          <Button
            title="Use the last good copy"
            icon="arrow-undo-outline"
            disabled={busy}
            onPress={() =>
              confirm(
                'Use the last good copy?',
                'Entries added after that copy was made won’t appear in your list. Their values stay on this device but can’t be reached from the app.',
                'Use copy',
                'previous',
              )
            }
          />
        </View>
      ) : null}

      <View style={styles.option}>
        <Text style={[textStyles.subhead, styles.soft]}>
          Start with an empty list and restore everything from an encrypted backup file.
        </Text>
        <Button
          title="Restore from a backup file"
          variant="secondary"
          icon="folder-open-outline"
          disabled={busy}
          onPress={() =>
            confirm(
              'Restore from a backup?',
              'Your list will be emptied first (the damaged one is kept aside), then you choose the backup file and enter its password.',
              'Continue',
              'backup',
            )
          }
        />
      </View>

      <View style={styles.option}>
        <Text style={[textStyles.subhead, styles.soft]}>
          Begin again with nothing listed. Existing entries won’t appear in the app.
        </Text>
        <Button
          title="Start with an empty vault"
          variant="destructive"
          icon="trash-outline"
          disabled={busy}
          onPress={() =>
            confirm(
              'Start with an empty vault?',
              'None of your current entries will be listed or reachable from the app. The damaged list is kept on this device, but the app can’t open it. Only do this if you have a backup or no other choice.',
              'Start empty',
              'empty',
              true,
            )
          }
        />
      </View>
    </View>
  );
};

export default IndexRecoveryCard;

const useStyles = makeStyles(({ colors }) => ({
  card: {
    alignSelf: 'stretch',
    gap: 14,
    padding: 16,
    borderRadius: radii.md,
    backgroundColor: colors.surfaceRaised,
    marginTop: 8,
  },
  soft: { color: colors.textSoft },
  option: { gap: 8 },
}));
