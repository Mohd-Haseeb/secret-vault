import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Button, Callout, EmptyState, haptics, ListRow, Section, useConfirm } from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles } from '../theming';
import { SecretSummary } from '../types';
import { DuplicateGroup, findDuplicateGroups } from '../vault/duplicates';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'Duplicates'>;

function describe(entry: SecretSummary): string {
  const sites = (entry.websites ?? []).join(', ');
  const date = new Date(entry.updatedAt).toLocaleDateString();
  return [entry.username, sites, `Updated ${date}`].filter(Boolean).join(' · ');
}

const GroupCard: React.FC<{ group: DuplicateGroup; busy: boolean; onMerge: (keepId: string, ids: string[]) => void }> = ({
  group,
  busy,
  onMerge,
}) => {
  const styles = useStyles();
  const [keepId, setKeepId] = useState(group.entries[0].id);
  const keep = group.entries.find((entry) => entry.id === keepId) ?? group.entries[0];
  return (
    <View style={styles.group}>
      <Section title={`${group.entries.length} logins for ${keep.username}`}>
        {group.entries.map((entry) => (
          <ListRow
            key={entry.id}
            title={entry.label}
            subtitle={describe(entry)}
            subtitleLines={3}
            icon={entry.id === keep.id ? 'radio-button-on' : 'radio-button-off'}
            accessibilityRole="radio"
            selected={entry.id === keep.id}
            onPress={() => setKeepId(entry.id)}
            chevron={false}
            accessibilityLabel={`${entry.label}, ${entry.id === keep.id ? 'kept' : 'tap to keep'}`}
          />
        ))}
      </Section>
      <Button
        title="Merge into selected"
        variant="secondary"
        disabled={busy}
        loading={busy}
        onPress={() =>
          onMerge(
            keep.id,
            group.entries.filter((entry) => entry.id !== keep.id).map((entry) => entry.id),
          )
        }
        fullWidth
      />
    </View>
  );
};

const DuplicatesScreen: React.FC<Props> = () => {
  const styles = useStyles();
  const entries = useVaultState((s) => s.entries);
  const { mergeEntries } = useVaultActions();
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();
  // Two quick taps must not stack two dialogs (busy only flips after confirming).
  const dialogOpenRef = useRef(false);
  const dialogTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (dialogTimerRef.current) clearTimeout(dialogTimerRef.current);
    },
    [],
  );
  const groups = useMemo(() => findDuplicateGroups(entries), [entries]);

  const onMerge = useCallback(
    (keepId: string, otherIds: string[]) => {
      if (dialogOpenRef.current || busy) return;
      dialogOpenRef.current = true;
      // Released shortly after: a native Alert gives no callback on dismiss.
      if (dialogTimerRef.current) clearTimeout(dialogTimerRef.current);
      dialogTimerRef.current = setTimeout(() => {
        dialogTimerRef.current = null;
        dialogOpenRef.current = false;
      }, 1000);
      const keep = entries.find((entry) => entry.id === keepId);
      confirm({
        title: `Merge ${otherIds.length + 1} logins?`,
        message: `“${keep?.label ?? 'This login'}” keeps its password. Other passwords go to its history, and sites, tags and notes are combined. The other ${otherIds.length === 1 ? 'login is' : 'logins are'} deleted. This can’t be undone.`,
        confirmText: 'Merge',
        onConfirm: () => {
          setBusy(true);
          void mergeEntries(keepId, otherIds)
            .then((ok) => {
              if (ok) haptics.success();
            })
            .finally(() => setBusy(false));
        },
      });
    },
    [busy, confirm, entries, mergeEntries],
  );

  if (groups.length === 0) {
    return (
      <EmptyState
        icon="checkmark-circle-outline"
        title="No duplicates found"
        body="Logins with the same username and site show up here."
      />
    );
  }
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Callout
        tone="info"
        title="Pick the login to keep"
        body="Its password stays. The others’ passwords are saved in its history."
      />
      {groups.map((group) => (
        <GroupCard key={group.key} group={group} busy={busy} onMerge={onMerge} />
      ))}
      <Text style={styles.muted}>Merging asks for your device lock.</Text>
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
  group: { gap: 12 },
  muted: { ...textStyles.footnote, color: colors.textMuted, textAlign: 'center' },
}));

export default DuplicatesScreen;
