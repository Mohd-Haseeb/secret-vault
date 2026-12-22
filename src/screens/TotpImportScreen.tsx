import Ionicons from '@expo/vector-icons/Ionicons';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button, Callout, EmptyState, haptics, ListRow, Section, Sheet, TextField, useConfirm } from '../components/ui';
import { RootStackParamList } from '../navigation/types';
import { layout } from '../theme';
import { makeStyles, useTheme } from '../theming';
import type { SecretSummary } from '../types';
import { clearImportSession, ImportSession, readImportSession } from '../vault/totpImportSession';
import {
  accountTitle,
  buildImportItems,
  ImportRow,
  isLogin,
  loginsForIssuer,
  planTotpImport,
} from '../vault/totpImportPlan';
import type { SkippedReason } from '../vault/totpMigration';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'TotpImport'>;

/** How many logins the destination sheet lists before asking to search. */
const SHEET_LIMIT = 30;

const SKIP_REASONS: Record<SkippedReason, string> = {
  hotp: 'Counter-based (HOTP) codes aren’t supported',
  md5: 'MD5 codes aren’t supported',
  short: 'Its key is too short',
  unsupported: 'A kind of code Secret Vault can’t make',
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Result = { created: number; updated: number; failed: number; leftOut: number };

/** The accounts scanned from a Google Authenticator export: choose where each one goes, then import. */
const TotpImportScreen: React.FC<Props> = ({ navigation }) => {
  const styles = useStyles();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const confirm = useConfirm();
  const { importTotpAccounts } = useVaultActions();
  const entries = useVaultState((s) => s.entries);
  const lockVersion = useVaultState((s) => s.lockVersion);

  const [session, setSession] = useState<ImportSession | null>(readImportSession);
  // One state, so there is a single place to drop the secrets the rows carry.
  const [plan, setPlan] = useState(() => planTotpImport(session?.accounts ?? [], entries));
  const rows = plan.rows;
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  /** The scanner takes the session back ("Scan the rest"), so leaving must not drop it. */
  const handedOffRef = useRef(false);
  const aliveRef = useRef(true);
  const lockVersionRef = useRef(lockVersion);

  const forget = useCallback(() => {
    clearImportSession();
    setSession(null);
    setPlan({ rows: [], merged: 0 });
    setEditing(null);
  }, []);

  // A lock drops the scanned secrets before the next paint.
  useLayoutEffect(() => {
    if (lockVersionRef.current === lockVersion) return;
    lockVersionRef.current = lockVersion;
    forget();
    setResult(null);
  }, [lockVersion, forget]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (!handedOffRef.current) clearImportSession();
    };
  }, []);

  const byId = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);
  const targetOf = (row: ImportRow) => (row.targetId ? byId.get(row.targetId) : undefined);
  const chosen = rows.filter((row) => row.include).length;
  const missingParts = session && session.totalParts > session.scannedParts ? session : null;
  const skipped = session?.skipped ?? [];

  const destination = (row: ImportRow) => {
    const target = targetOf(row);
    if (!row.include) return target?.hasTotp ? `${target.label} already has a code. Not imported.` : 'Not imported';
    if (!target) return 'New entry';
    return target.hasTotp ? `Replace the code on ${target.label}` : `Add to ${target.label}`;
  };

  const update = (key: string, patch: Partial<ImportRow>) =>
    setPlan((current) => ({
      ...current,
      rows: current.rows.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    }));

  const runImport = async () => {
    if (busy) return;
    setBusy(true);
    const version = lockVersionRef.current;
    const items = buildImportItems(rows, entries);
    const leftOut = rows.length - items.length;
    try {
      const saved = await importTotpAccounts(items);
      if (!aliveRef.current || version !== lockVersionRef.current) return;
      if (!saved) {
        haptics.warning();
        return;
      }
      haptics.success();
      clearImportSession();
      setPlan({ rows: [], merged: 0 });
      // The result still names what was skipped or not scanned; the accounts themselves go.
      setSession((current) => current && { ...current, accounts: [] });
      setResult({ ...saved, failed: items.length - saved.created - saved.updated, leftOut });
    } finally {
      if (aliveRef.current) setBusy(false);
    }
  };

  const startImport = () => {
    const replacing = rows.filter((row) => row.include && targetOf(row)?.hasTotp).length;
    if (replacing === 0) {
      void runImport();
      return;
    }
    confirm({
      title: 'Replace existing codes?',
      message: `${plural(replacing, 'login already has', 'logins already have')} a 2FA code. ${
        replacing === 1 ? 'It' : 'Each one'
      } will be replaced, and the old code can’t be brought back.`,
      confirmText: 'Replace',
      destructive: true,
      onConfirm: () => void runImport(),
    });
  };

  const scan = () => {
    handedOffRef.current = true;
    navigation.replace('TotpScan', { mode: 'import' });
  };

  const done = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.replace('VaultList');
  };

  const editingRow = rows.find((row) => row.key === editing);
  const closeSheet = useCallback(() => {
    setEditing(null);
    setQuery('');
  }, []);

  const choose = (patch: Partial<ImportRow>) => {
    if (editing) update(editing, patch);
    haptics.selection();
    closeSheet();
  };

  /** Logins the edited row can go to: its issuer's first, and none that another row already uses. */
  const sheetLogins = (): { shown: SecretSummary[]; more: number; total: number } => {
    if (!editingRow) return { shown: [], more: 0, total: 0 };
    const taken = new Set(
      rows.filter((row) => row.include && row.key !== editingRow.key).map((row) => row.targetId),
    );
    const logins = entries.filter((entry) => isLogin(entry) && !taken.has(entry.id));
    const first = new Set(loginsForIssuer(editingRow.params.issuer, logins).map((entry) => entry.id));
    const needle = query.trim().toLocaleLowerCase();
    const found = logins
      .filter((entry) => !needle || `${entry.label} ${entry.username ?? ''}`.toLocaleLowerCase().includes(needle))
      .sort(
        (a, b) =>
          Number(first.has(b.id)) - Number(first.has(a.id)) || a.label.localeCompare(b.label),
      );
    return { shown: found.slice(0, SHEET_LIMIT), more: Math.max(0, found.length - SHEET_LIMIT), total: logins.length };
  };
  const choices = sheetLogins();

  const skippedSection =
    skipped.length > 0 ? (
      <Section title="Can’t be imported" footer="Keep these in Google Authenticator.">
        {skipped.map((item, index) => (
          <ListRow
            key={`${index}-${item.name}`}
            icon="alert-circle-outline"
            iconColor={colors.warning}
            title={item.name}
            subtitle={SKIP_REASONS[item.reason]}
          />
        ))}
      </Section>
    ) : null;

  if (result) {
    const added = result.created + result.updated;
    return (
      <View style={styles.screen}>
        <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
          <View accessibilityLiveRegion="polite" style={styles.stack}>
            <Callout
              tone="success"
              title={`Added ${plural(added, 'code', 'codes')}`}
              body={[
                result.created > 0 ? `${plural(result.created, 'new entry', 'new entries')}.` : null,
                result.updated > 0 ? `${result.updated} added to logins you already had.` : null,
                result.leftOut > 0 ? `${plural(result.leftOut, 'account', 'accounts')} left out.` : null,
              ]
                .filter(Boolean)
                .join(' ')}
            />
            {result.failed > 0 ? (
              <Callout
                tone="danger"
                title={`${plural(result.failed, 'code wasn’t', 'codes weren’t')} saved`}
                body="Scan the export again to retry, and keep it in Google Authenticator until then."
              />
            ) : null}
            {missingParts ? (
              <Callout
                tone="warning"
                title={`Only ${missingParts.scannedParts} of ${missingParts.totalParts} export codes scanned`}
                body="The accounts on the other codes weren’t imported."
              />
            ) : null}
            <Callout
              tone="warning"
              title="Check a code first"
              body="Sign in somewhere with a code from Secret Vault before you delete anything from Google Authenticator."
            />
          </View>
          {skippedSection}
          <Button title="Done" onPress={done} size="lg" fullWidth />
        </ScrollView>
      </View>
    );
  }

  if (rows.length === 0 && skipped.length === 0) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        <EmptyState
          icon="qr-code-outline"
          title="Nothing to import"
          body="Scanned accounts are dropped when the vault locks. Scan the export codes again."
        >
          <Button title="Scan export codes" icon="qr-code-outline" size="lg" onPress={scan} />
        </EmptyState>
      </ScrollView>
    );
  }

  return (
    <View style={styles.screen}>
      <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        {missingParts ? (
          <Callout
            tone="warning"
            title={`Only ${missingParts.scannedParts} of ${missingParts.totalParts} export codes scanned`}
            body="Accounts on the other codes aren’t listed."
            actionLabel="Scan the rest"
            onAction={scan}
          />
        ) : null}
        {rows.length > 0 ? (
          <Section
            title="Accounts"
            footer={
              plan.merged > 0
                ? `${plural(plan.merged, 'repeated account was', 'repeated accounts were')} merged. Tap an account to change where it goes.`
                : 'Tap an account to change where it goes.'
            }
          >
            {rows.map((row) => {
              const title = accountTitle(row.params);
              const account = row.params.issuer ? row.params.account : undefined;
              return (
                <View key={row.key} style={styles.row}>
                  <Pressable
                    onPress={() => {
                      haptics.selection();
                      update(row.key, { include: !row.include });
                    }}
                    disabled={busy}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: row.include, disabled: busy }}
                    accessibilityLabel={`Import ${[title, account].filter(Boolean).join(', ')}`}
                    style={styles.check}
                  >
                    <Ionicons
                      name={row.include ? 'checkbox' : 'square-outline'}
                      size={24}
                      color={row.include ? colors.accent : colors.textMuted}
                    />
                  </Pressable>
                  <ListRow
                    title={title}
                    subtitle={[account, destination(row)].filter(Boolean).join('\n')}
                    subtitleLines={4}
                    onPress={() => setEditing(row.key)}
                    accessibilityHint="Changes where this code goes"
                    disabled={busy}
                    style={styles.rowBody}
                  />
                </View>
              );
            })}
          </Section>
        ) : null}
        {skippedSection}
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
        {rows.length > 0 ? (
          <Button
            title={busy ? 'Importing…' : `Import ${plural(chosen, 'code', 'codes')}`}
            icon="download-outline"
            onPress={startImport}
            disabled={busy || chosen === 0}
            loading={busy}
            size="lg"
            fullWidth
          />
        ) : (
          <Button title="Done" onPress={done} size="lg" fullWidth />
        )}
      </View>

      <Sheet
        visible={!!editingRow}
        onClose={closeSheet}
        title="Where should it go?"
        subtitle={editingRow ? accountTitle(editingRow.params) : undefined}
      >
        {editingRow ? (
          <>
            <Section>
              <ListRow
                icon="add-circle-outline"
                title="New entry"
                subtitle="A login that only holds this code"
                accessibilityRole="radio"
                selected={editingRow.include && !editingRow.targetId}
                trailing={<Selected on={editingRow.include && !editingRow.targetId} />}
                chevron={false}
                onPress={() => choose({ include: true, targetId: null })}
              />
              <ListRow
                icon="close-circle-outline"
                title="Don’t import"
                accessibilityRole="radio"
                selected={!editingRow.include}
                trailing={<Selected on={!editingRow.include} />}
                chevron={false}
                onPress={() => choose({ include: false })}
              />
            </Section>
            {choices.total > 8 ? (
              <TextField
                label="Search logins"
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
                autoCorrect={false}
                containerStyle={styles.search}
              />
            ) : null}
            {choices.shown.length > 0 ? (
              <Section
                title="Add to a login"
                footer={choices.more > 0 ? `Search to see ${choices.more} more.` : undefined}
              >
                {choices.shown.map((entry) => {
                  const on = editingRow.include && editingRow.targetId === entry.id;
                  return (
                    <ListRow
                      key={entry.id}
                      title={entry.label}
                      subtitle={
                        entry.hasTotp
                          ? 'Has a code already. It will be replaced.'
                          : entry.username || undefined
                      }
                      accessibilityRole="radio"
                      selected={on}
                      trailing={<Selected on={on} />}
                      chevron={false}
                      onPress={() => choose({ include: true, targetId: entry.id })}
                    />
                  );
                })}
              </Section>
            ) : null}
          </>
        ) : null}
      </Sheet>
    </View>
  );
};

const Selected: React.FC<{ on: boolean }> = ({ on }) => {
  const { colors } = useTheme();
  return on ? <Ionicons name="checkmark" size={20} color={colors.accent} /> : null;
};

export default TotpImportScreen;

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: layout.gutter,
    paddingBottom: 32,
    gap: 16,
  },
  stack: { gap: 16 },
  row: { flexDirection: 'row', alignItems: 'center' },
  check: { width: 48, minHeight: 56, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
  rowBody: { flex: 1, paddingLeft: 4 },
  search: { marginBottom: 12 },
  footer: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: layout.gutter,
    paddingTop: 12,
    backgroundColor: colors.background,
  },
}));
