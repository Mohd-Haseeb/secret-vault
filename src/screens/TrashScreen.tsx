import Ionicons from '@expo/vector-icons/Ionicons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Button, Callout, EmptyState, haptics, ListRow, Section, useConfirm } from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { SecretSummary } from '../types';
import { ENTRY_TEMPLATES, resolveEntryKind } from '../vault/templates';
import { formatRelativeTime } from '../vault/vaultHelpers';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'Trash'>;
type IconName = React.ComponentProps<typeof Ionicons>['name'];

const TRASH_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function trashSubtitle(entry: SecretSummary, nowMs: number): string {
  const kindTitle = ENTRY_TEMPLATES[resolveEntryKind(entry)].title;
  if (!entry.deletedAt) return kindTitle;
  const deletedMs = Date.parse(entry.deletedAt);
  if (!Number.isFinite(deletedMs)) return kindTitle;
  const expiresAt = deletedMs + TRASH_RETENTION_DAYS * DAY_MS;
  const daysLeft = Math.max(0, Math.ceil((expiresAt - nowMs) / DAY_MS));
  const leftText =
    daysLeft === 0 ? 'Deletes soon' : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left`;
  return `Deleted ${formatRelativeTime(entry.deletedAt, nowMs)} · ${leftText}`;
}

const TrashScreen: React.FC<Props> = () => {
  const { colors } = useTheme();
  const styles = useStyles();
  const confirm = useConfirm();
  const rawTrashed = useVaultState((s) => s.trashedEntries);
  const { restoreDeletedSecret, permanentlyDeleteSecret, emptyTrash } = useVaultActions();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [emptying, setEmptying] = useState(false);

  const trashedEntries = useMemo(
    () =>
      [...(rawTrashed ?? [])].sort((a, b) =>
        (b.deletedAt ?? '') > (a.deletedAt ?? '') ? 1 : (b.deletedAt ?? '') < (a.deletedAt ?? '') ? -1 : 0,
      ),
    [rawTrashed],
  );

  const busy = busyId !== null || emptying;
  const nowMs = Date.now();

  const handleRestore = async (id: string) => {
    if (busy) return;
    setBusyId(id);
    try {
      const ok = await restoreDeletedSecret(id);
      if (ok) haptics.success();
    } finally {
      setBusyId(null);
    }
  };

  const confirmPermanentDelete = (id: string) => {
    if (busy) return;
    haptics.warning();
    confirm({
      title: 'Delete permanently?',
      message: 'This item and its secrets will be erased from this device and cannot be recovered.',
      confirmText: 'Delete permanently',
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setBusyId(id);
          try {
            const ok = await permanentlyDeleteSecret(id);
            if (ok) haptics.warning();
          } finally {
            setBusyId(null);
          }
        })();
      },
    });
  };

  const confirmEmptyTrash = () => {
    if (busy || trashedEntries.length === 0) return;
    const count = trashedEntries.length;
    haptics.warning();
    confirm({
      title: 'Empty trash?',
      message:
        count === 1
          ? 'Permanently delete this item? This cannot be undone.'
          : `Permanently delete all ${count} items? This cannot be undone.`,
      confirmText: 'Empty trash',
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setEmptying(true);
          try {
            const ok = await emptyTrash();
            if (ok) haptics.warning();
          } finally {
            setEmptying(false);
          }
        })();
      },
    });
  };

  if (trashedEntries.length === 0) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.emptyContent}>
        <EmptyState
          icon="trash-outline"
          title="No recently deleted items"
          body="Items stay on this device encrypted for 30 days before being permanently deleted, and are hidden from autofill and search meanwhile."
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Callout
        tone="info"
        icon="time-outline"
        title="Kept for 30 days"
        body="Items stay on this device encrypted for 30 days before being permanently deleted, and are hidden from autofill and search meanwhile."
        style={styles.callout}
      />

      {trashedEntries.map((entry) => {
        const template = ENTRY_TEMPLATES[resolveEntryKind(entry)];
        const isRowBusy = busyId === entry.id;
        return (
          <Section key={entry.id} style={styles.entrySection}>
            <ListRow
              icon={template.icon as IconName}
              iconColor={colors.textSoft}
              title={entry.label}
              subtitle={trashSubtitle(entry, nowMs)}
              subtitleLines={2}
            />
            <View style={styles.actionsRow}>
              <Button
                title="Restore"
                icon="arrow-undo-outline"
                variant="secondary"
                onPress={() => void handleRestore(entry.id)}
                disabled={busy}
                loading={isRowBusy}
                style={styles.actionBtn}
              />
              <Button
                title="Delete permanently"
                icon="trash-outline"
                variant="destructive"
                onPress={() => confirmPermanentDelete(entry.id)}
                disabled={busy}
                style={styles.actionBtn}
              />
            </View>
          </Section>
        );
      })}

      <View style={styles.emptyTrashWrap}>
        <Button
          title={emptying ? 'Emptying…' : 'Empty trash'}
          icon="trash-outline"
          variant="destructive"
          onPress={confirmEmptyTrash}
          disabled={busy}
          loading={emptying}
          fullWidth
          size="lg"
        />
        <Text style={styles.footerText}>
          Permanently deleted items are erased from this device and cannot be recovered.
        </Text>
      </View>
    </ScrollView>
  );
};

export default TrashScreen;

const useStyles = makeStyles(({ textStyles }) => ({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 48,
  },
  emptyContent: {
    flexGrow: 1,
    justifyContent: 'center',
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    padding: layout.gutter,
  },
  callout: {
    marginBottom: layout.sectionGap,
  },
  entrySection: {
    marginBottom: 16,
  },
  actionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    padding: 12,
  },
  actionBtn: {
    flexGrow: 1,
    flexBasis: 140,
  },
  emptyTrashWrap: {
    marginTop: 8,
    gap: 10,
  },
  footerText: {
    ...textStyles.footnote,
    paddingHorizontal: 4,
    textAlign: 'center',
  },
}));
