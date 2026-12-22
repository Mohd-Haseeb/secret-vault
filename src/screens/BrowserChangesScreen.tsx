import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { willApply, type ChangePlanItem } from '../backup/changesData';
import { Button, Callout, EmptyState, haptics, ListRow, Section, TextField, useConfirm } from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles } from '../theming';
import { formatRelativeTime } from '../vault/vaultHelpers';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'BrowserChanges'>;

const FIELD_NAMES: Record<string, string> = {
  label: 'name',
  username: 'username',
  password: 'password',
  websites: 'websites',
  notes: 'notes',
};

function describe(item: ChangePlanItem): string {
  const what =
    item.op === 'create'
      ? 'New login'
      : `Changed ${item.fields.map((f) => FIELD_NAMES[f] ?? f).join(', ')}`;
  const renamed = item.previousLabel ? ` (was “${item.previousLabel}”)` : '';
  const status: Record<ChangePlanItem['status'], string> = {
    ready: '',
    conflict: ' · Also changed on this phone since. Tick to use the Chrome version.',
    missing: ' · This item was deleted here, so it is skipped.',
    'not-login': ' · Skipped: this item is no longer a login.',
    exists: ' · Already added.',
  };
  return `${what}${renamed}${status[item.status]}`;
}

/**
 * Review changes made in the Chrome extension (logins added or edited there) and apply them.
 * Ticked changes are applied after device auth; the rest of the file is declined.
 */
const BrowserChangesScreen: React.FC<Props> = ({ navigation }) => {
  const styles = useStyles();
  const view = useVaultState((s) => s.browserChanges);
  const { unlockBrowserChanges, replanBrowserChanges, applyBrowserChanges, discardBrowserChanges } =
    useVaultActions();
  const confirm = useConfirm();
  const [include, setInclude] = useState<string[]>([]);
  const [password, setPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The typed password never outlives this screen or a lock.
  const lockVersion = useVaultState((s) => s.lockVersion);
  useEffect(() => {
    setPassword('');
    setInclude([]);
  }, [lockVersion]);

  const toggle = useCallback(
    (id: string) => {
      const next = include.includes(id) ? include.filter((x) => x !== id) : [...include, id];
      setInclude(next);
      void replanBrowserChanges(next);
    },
    [include, replanBrowserChanges],
  );

  if (!view) {
    return (
      <EmptyState
        icon="checkmark-circle-outline"
        title="No changes from Chrome"
        body="Logins you add or edit in Secret Vault for Chrome show up here once they reach your backup folder."
      />
    );
  }

  const unlock = async () => {
    if (!password || busy) return;
    setBusy(true);
    const ok = await unlockBrowserChanges(password);
    setBusy(false);
    setPassword('');
    setPasswordError(ok ? null : 'Wrong backup password, or the file is damaged.');
  };

  if (view.needsPassword) {
    return (
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Callout
          tone="info"
          icon="lock-closed-outline"
          title="Enter your backup password"
          body="These changes from Chrome are encrypted with the password of the backup Chrome had loaded."
        />
        <TextField
          label="Backup password"
          value={password}
          onChangeText={setPassword}
          secureToggle
          autoCapitalize="none"
          autoCorrect={false}
          error={passwordError}
          onSubmitEditing={() => void unlock()}
        />
        <Button title="Open" onPress={() => void unlock()} loading={busy} disabled={!password || busy} fullWidth />
        <Button title="Not now" variant="secondary" onPress={() => navigation.goBack()} fullWidth />
      </ScrollView>
    );
  }

  const chosen = new Set(include);
  const toApply = view.items.filter((item) => willApply(item, chosen)).length;
  const when = view.createdAt ? formatRelativeTime(view.createdAt, Date.now()) : '';

  const apply = () => {
    if (busy) return;
    const declined = view.items.length - toApply;
    confirm({
      title: toApply === 0 ? 'Decline these changes?' : `Apply ${toApply} ${toApply === 1 ? 'change' : 'changes'}?`,
      message:
        (toApply > 0 ? 'Changed passwords keep their old value in history. ' : '') +
        (declined > 0 ? `${declined} unticked ${declined === 1 ? 'change is' : 'changes are'} declined, and Chrome drops ${declined === 1 ? 'it' : 'them'} after your next backup.` : ''),
      confirmText: toApply === 0 ? 'Decline' : 'Apply',
      onConfirm: () => {
        setBusy(true);
        void applyBrowserChanges(include)
          .then((n) => {
            if (n !== null) {
              haptics.success();
              navigation.goBack();
            }
          })
          .finally(() => setBusy(false));
      },
    });
  };

  const discard = () =>
    confirm({
      title: 'Discard all changes from Chrome?',
      message: 'None of them are applied. Chrome drops them after your next backup.',
      confirmText: 'Discard',
      destructive: true,
      onConfirm: () => {
        void discardBrowserChanges().then(() => navigation.goBack());
      },
    });

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Callout
        tone="info"
        icon="desktop-outline"
        title={`From ${view.deviceName}`}
        body={`${view.items.length} ${view.items.length === 1 ? 'change' : 'changes'} made in Secret Vault for Chrome${when ? `, ${when}` : ''}. Applying asks for your device lock.`}
      />
      <Section title="Changes">
        {view.items.map((item) => {
          const ticked = willApply(item, chosen);
          const canTick = item.status === 'conflict';
          return (
            <ListRow
              key={item.changeId}
              title={item.label || 'Login'}
              subtitle={describe(item)}
              subtitleLines={4}
              icon={
                item.status === 'ready'
                  ? 'checkmark-circle'
                  : canTick
                    ? ticked
                      ? 'checkbox'
                      : 'square-outline'
                    : 'remove-circle-outline'
              }
              chevron={false}
              disabled={!canTick && item.status !== 'ready'}
              onPress={canTick ? () => toggle(item.changeId) : undefined}
              accessibilityLabel={`${item.label}, ${describe(item)}, ${ticked ? 'will be applied' : 'will not be applied'}`}
            />
          );
        })}
      </Section>
      <Button
        title={toApply === 0 ? 'Decline all' : `Apply ${toApply} ${toApply === 1 ? 'change' : 'changes'}`}
        onPress={apply}
        loading={busy}
        disabled={busy}
        fullWidth
      />
      <View style={styles.row}>
        <Button title="Later" variant="secondary" onPress={() => navigation.goBack()} style={styles.flex} />
        <Button title="Discard all" variant="destructive" onPress={discard} style={styles.flex} />
      </View>
      <Text style={styles.muted}>
        New logins are marked “New” in your vault. Your phone stays the main copy: Chrome updates from your next backup.
      </Text>
    </ScrollView>
  );
};

const useStyles = makeStyles(({ colors, textStyles }) => ({
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
    gap: 16,
  },
  row: { flexDirection: 'row', gap: 12 },
  flex: { flex: 1 },
  muted: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center' },
}));

export default BrowserChangesScreen;
