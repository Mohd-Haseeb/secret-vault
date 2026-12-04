import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Platform,
  ScrollView,
  SectionList,
  SectionListRenderItemInfo,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import FadeIn from '../components/app/FadeIn';
import KindFilter from '../components/app/KindFilter';
import NewEntryMenu from '../components/app/NewEntryMenu';
import IconButton from '../components/IconButton';
import { Button, Callout, EmptyState, Fab, haptics, ListRow, Section, Sheet } from '../components/ui';
import { animateNextLayout } from '../components/ui/motion';
import EntryRow from '../components/vault/EntryRow';
import CodesList from '../components/vault/CodesList';
import { buildHaystack, collator, comparators, ListSortMode, selectCodeEntries } from '../components/vault/listLogic';
import {
  ActiveFilter,
  ActiveFilterChips,
  DEFAULT_SORT,
  FilterPanel,
  SelectGroup,
  SelectRow,
  sortLabel,
} from '../components/vault/FilterControls';
import QuickActionsSheet from '../components/vault/QuickActionsSheet';
import SearchField from '../components/vault/SearchField';
import VaultModeSwitch, { VaultMode } from '../components/vault/VaultModeSwitch';
import { chunk, SIDEBAR_WIDTH, useResponsiveLayout } from '../layout/responsive';
import { RootStackParamList } from '../navigation/types';
import { getUiFlag, getUiNumber, setUiFlag, setUiNumber } from '../storage/uiPrefs';
import { layout as metrics } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { EntryKind, SecretDraft, SecretSummary } from '../types';
import { ENTRY_KIND_FILTER_ORDER, ENTRY_TEMPLATES, resolveEntryKind } from '../vault/templates';
import { VaultState } from '../vault/contract';
import { useVaultActions, useVaultState } from '../vault/VaultProvider';

type Props = NativeStackScreenProps<RootStackParamList, 'VaultList'>;
type IconName = React.ComponentProps<typeof Ionicons>['name'];

type IndexedEntry = { entry: SecretSummary; haystack: string };

/** The backup error to show, only when backups are on and set up (a string, so selecting it is cheap). */
function selectBackupError({ autoBackup: b }: VaultState): string | null {
  return b.ready && b.enabled && b.configured && b.lastError ? b.lastError : null;
}

/** null until the auto-backup status has loaded. */
function selectBackupOn({ autoBackup: b }: VaultState): boolean | null {
  return b.ready ? b.enabled && b.configured : null;
}

function selectAutofillNeedsSetup({ autofill, settings }: VaultState): boolean {
  return (
    Platform.OS === 'android' &&
    autofill.supported &&
    (!settings.autofillEnabled ||
      !autofill.serviceSelected ||
      autofill.browsers.some((b) => b.mode === 'off'))
  );
}
type ListSection = { key: string; title: string; count: number; data: SecretSummary[][] };

/** FAB height plus its margins; the list pads its end by this so the last row is reachable. */
const FAB_CLEARANCE = 112;
/** How far the FAB lifts while the Undo banner is showing. */
const UNDO_LIFT = 76;
/** Above this many rows LayoutAnimation over the list costs more than it adds (Android). */
const MAX_ANIMATED_ROWS = 60;

type GridRowProps = {
  row: SecretSummary[];
  columns: number;
  onOpen: (id: string) => void;
  onCopy: (id: string) => void;
  onLongPress: (id: string) => void;
};

const GridRow = React.memo(function GridRow({ row, columns, onOpen, onCopy, onLongPress }: GridRowProps) {
  const styles = useStyles();
  return (
    <View style={styles.gridRow}>
      {row.map((entry) => (
        <View key={entry.id} style={styles.gridCell}>
          <EntryRow
            entry={entry}
            variant="card"
            onOpen={onOpen}
            onCopy={onCopy}
            onLongPress={onLongPress}
          />
        </View>
      ))}
      {Array.from({ length: columns - row.length }, (_, index) => (
        <View key={`spacer-${index}`} style={styles.gridCell} />
      ))}
    </View>
  );
},
// chunk() builds new row arrays on every list update; a row whose entries are
// the same objects hasn't changed.
(prev, next) =>
  prev.columns === next.columns &&
  prev.onOpen === next.onOpen &&
  prev.onCopy === next.onCopy &&
  prev.onLongPress === next.onLongPress &&
  prev.row.length === next.row.length &&
  prev.row.every((entry, index) => entry === next.row[index]),
);

const SectionHeader = React.memo(function SectionHeader({ title, count }: { title: string; count: number }) {
  const { textStyles } = useTheme();
  const styles = useStyles();
  return (
    <View
      style={styles.sectionHeader}
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${title}, ${count} ${count === 1 ? 'item' : 'items'}`}
    >
      <Text style={textStyles.sectionHeader}>{title}</Text>
      <Text style={styles.sectionCount}>{count}</Text>
    </View>
  );
});

/** "Turn on automatic backups" stays hidden this long after it is dismissed. */
const BACKUP_NUDGE_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

const VaultListScreen: React.FC<Props> = ({ navigation, route }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const { copySecret, copyTotpCode, lockNow, retryLoad } = useVaultActions();
  const entries = useVaultState((s) => s.entries);
  const isLoading = useVaultState((s) => s.isLoading);
  const loadError = useVaultState((s) => s.loadError);
  const sessionLocked = useVaultState((s) => s.sessionLocked);
  const canLock = useVaultState((s) => s.supportsRuntimeDeviceAuth);
  const hasPendingUndo = useVaultState((s) => s.hasPendingUndo);
  const autofillNeedsSetup = useVaultState(selectAutofillNeedsSetup);
  const backupError = useVaultState(selectBackupError);
  const backupOn = useVaultState(selectBackupOn);
  const [searchQuery, setSearchQuery] = useState('');
  const deferredQuery = useDeferredValue(searchQuery);
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [activeCollection, setActiveCollection] = useState<string | null>(null);
  const [activeKind, setActiveKind] = useState<EntryKind | null>(null);
  const [sortMode, setSortMode] = useState<ListSortMode>(DEFAULT_SORT);
  const [menuOpen, setMenuOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [quickActionsId, setQuickActionsId] = useState<string | null>(null);
  /** Passwords (the vault list) or the 2FA codes view; remembered between launches. */
  const [mode, setModeState] = useState<VaultMode>('passwords');
  const codesMode = mode === 'codes';
  const setMode = useCallback((next: VaultMode) => {
    setModeState(next);
    void setUiFlag('vaultShowsCodes', next === 'codes');
  }, []);
  useEffect(() => {
    let cancelled = false;
    void getUiFlag('vaultShowsCodes').then((codes) => {
      if (!cancelled && codes) setModeState('codes');
    });
    return () => {
      cancelled = true;
    };
  }, []);
  /** null until read from storage, so the nudge never flashes. */
  const [nudgeDismissed, setNudgeDismissed] = useState<boolean | null>(null);
  /** Epoch ms the "turn on backups" nudge is hidden until; null until read from storage. */
  const [backupSnoozedUntil, setBackupSnoozedUntil] = useState<number | null>(null);
  const searchRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const responsive = useResponsiveLayout();
  const columns = responsive.entryColumns;

  // Re-read on every focus: this screen stays mounted under Backup, Settings and
  // Onboarding, which can change these (e.g. turning backups off snoozes the nudge).
  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      void getUiFlag('autofillNudgeDismissed').then((value) => {
        if (!cancelled) setNudgeDismissed(value);
      });
      void getUiNumber('backupNudgeSnoozedUntil').then((value) => {
        if (!cancelled) setBackupSnoozedUntil(value);
      });
      return () => {
        cancelled = true;
      };
    }, []),
  );

  const openNew = useCallback(() => setMenuOpen(true), []);
  const pickKind = useCallback(
    (kind: EntryKind) => {
      setMenuOpen(false);
      navigation.navigate('SecretEditor', { kind });
    },
    [navigation],
  );

  // secretvault://search (shortcut / Quick Settings): focus once the list is
  // actually usable, i.e. loaded and unlocked, which on a cold start is after
  // the unlock prompt.
  const focusSearch = route.params?.focusSearch;
  const [searchFocusPending, setSearchFocusPending] = useState(false);
  useEffect(() => {
    if (!focusSearch) return;
    setSearchFocusPending(true);
    navigation.setParams({ focusSearch: undefined });
  }, [focusSearch, navigation]);
  useEffect(() => {
    if (!searchFocusPending || isLoading || sessionLocked) return;
    const timer = setTimeout(() => {
      searchRef.current?.focus();
      setSearchFocusPending(false);
    }, 150);
    return () => clearTimeout(timer);
  }, [searchFocusPending, isLoading, sessionLocked]);

  // Compact Android windows: a Material 3 search bar replaces the header
  // (title + separate search field), saving a row and keeping search pinned.
  const useSearchBar = Platform.OS === 'android' && !responsive.isExpanded;
  const insets = useSafeAreaInsets();

  const lockVault = useCallback(() => {
    haptics.light();
    lockNow();
  }, [lockNow]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerShown: !useSearchBar,
      title: codesMode ? '2FA codes' : 'Vault',
      headerLeft: () => <VaultModeSwitch mode={mode} onChange={setMode} />,
      headerRight: () => (
        <View style={styles.headerActions}>
          {canLock ? (
            <IconButton name="lock-closed-outline" label="Lock now" onPress={lockVault} color={colors.text} />
          ) : null}
          <IconButton
            name="settings-outline"
            label="Settings"
            onPress={() => navigation.navigate('Settings')}
            color={colors.text}
          />
        </View>
      ),
    });
  }, [navigation, useSearchBar, canLock, lockVault, codesMode, mode, setMode, colors.text, styles]);

  // ---- derived data -------------------------------------------------------

  const searchIndex = useMemo<IndexedEntry[]>(
    () => entries.map((entry) => ({ entry, haystack: buildHaystack(entry) })),
    [entries],
  );

  const entriesById = useMemo(() => new Map(entries.map((e) => [e.id, e])), [entries]);
  const hasAnyCodes = useMemo(() => entries.some((entry) => entry.hasTotp), [entries]);
  const codeEntries = useMemo(
    () => (codesMode ? selectCodeEntries(entries, deferredQuery) : []),
    [codesMode, entries, deferredQuery],
  );

  const kindCounts = useMemo(() => {
    const counts = new Map<EntryKind, number>();
    for (const entry of entries) {
      const kind = resolveEntryKind(entry);
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
    return ENTRY_KIND_FILTER_ORDER.filter((kind) => counts.has(kind)).map((kind) => ({
      kind,
      count: counts.get(kind) ?? 0,
    }));
  }, [entries]);

  const allTags = useMemo(
    () => Array.from(new Set(entries.flatMap((entry) => entry.tags))).sort(collator.compare),
    [entries],
  );

  const folders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      if (entry.collection) counts.set(entry.collection, (counts.get(entry.collection) ?? 0) + 1);
    }
    return Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) =>
      collator.compare(a.name, b.name),
    );
  }, [entries]);

  // Filters pointing at something that no longer exists (e.g. the last entry
  // with that tag was deleted) are ignored rather than hiding everything.
  const kind = activeKind && kindCounts.some((k) => k.kind === activeKind) ? activeKind : null;
  const tag = activeTag && allTags.includes(activeTag) ? activeTag : null;
  const collection =
    activeCollection && folders.some((f) => f.name === activeCollection) ? activeCollection : null;

  const filterCount = (collection ? 1 : 0) + (tag ? 1 : 0) + (sortMode !== DEFAULT_SORT ? 1 : 0);
  const isFiltering = !!kind || !!tag || !!collection;
  const trimmedQuery = deferredQuery.trim();
  const isSearching = searchQuery.trim().length > 0;

  const filteredEntries = useMemo(() => {
    const query = trimmedQuery.toLowerCase();
    const result: SecretSummary[] = [];
    for (const { entry, haystack } of searchIndex) {
      if (kind && resolveEntryKind(entry) !== kind) continue;
      if (tag && !entry.tags.includes(tag)) continue;
      if (collection && entry.collection !== collection) continue;
      if (query && !haystack.includes(query)) continue;
      result.push(entry);
    }
    return result;
  }, [collection, kind, tag, trimmedQuery, searchIndex]);

  const sections = useMemo<ListSection[]>(() => {
    const sorted = [...filteredEntries].sort(comparators[sortMode]);
    const pinned = sorted.filter((entry) => entry.pinned);
    const others = sorted.filter((entry) => !entry.pinned);
    const result: ListSection[] = [];
    if (pinned.length > 0) {
      result.push({ key: 'pinned', title: 'Pinned', count: pinned.length, data: chunk(pinned, columns) });
    }
    if (others.length > 0) {
      result.push({ key: 'all', title: 'All items', count: others.length, data: chunk(others, columns) });
    }
    return result;
  }, [columns, filteredEntries, sortMode]);

  // ---- actions --------------------------------------------------------------

  const openEntry = useCallback(
    (secretID: string) => navigation.navigate('SecretDetail', { secretID }),
    [navigation],
  );
  // Read through a ref so `copyEntry` stays stable: entries change on every stamp
  // (viewed, copied), and a new callback would re-render every memoized row.
  const entriesByIdRef = useRef(entriesById);
  entriesByIdRef.current = entriesById;
  const copyEntry = useCallback(
    (id: string) => {
      // A code-only login has no password: its copy button copies the 2FA code.
      const copy = entriesByIdRef.current.get(id)?.codeOnly ? copyTotpCode : copySecret;
      void copy(id).then((ok) => {
        if (ok) haptics.success();
      });
    },
    [copySecret, copyTotpCode],
  );
  const scanCode = useCallback(() => navigation.navigate('TotpScan'), [navigation]);
  const enterCodeKey = useCallback(
    () => navigation.navigate('SecretEditor', { kind: 'login', totpManual: true }),
    [navigation],
  );
  const clearSearch = useCallback(() => setSearchQuery(''), []);
  const openQuickActions = useCallback((id: string) => {
    haptics.light();
    setQuickActionsId(id);
  }, []);
  const closeQuickActions = useCallback(() => setQuickActionsId(null), []);
  const editDraft = useCallback(
    (draft: SecretDraft) => navigation.navigate('SecretEditor', { draft }),
    [navigation],
  );
  const showWifiQr = useCallback(
    (secretID: string) =>
      // `showWifiQr` opens the detail screen's "Share network" sheet (SecretDetail param).
      navigation.navigate('SecretDetail', { secretID, showWifiQr: true }),
    [navigation],
  );
  const openRestore = useCallback(
    // `section: 'restore'` puts Restore first on the Backup screen.
    () => navigation.navigate('Backup', { section: 'restore' }),
    [navigation],
  );

  const resetFilters = useCallback(() => {
    setActiveTag(null);
    setActiveCollection(null);
    setSortMode(DEFAULT_SORT);
  }, []);
  const clearSearchAndFilters = useCallback(() => {
    resetFilters();
    setActiveKind(null);
    setSearchQuery('');
  }, [resetFilters]);

  const openFilters = useCallback(() => {
    haptics.light();
    setFiltersOpen(true);
  }, []);

  const dismissNudge = useCallback(() => {
    setNudgeDismissed(true);
    void setUiFlag('autofillNudgeDismissed', true);
  }, []);

  const snoozeBackupNudge = useCallback(() => {
    const until = Date.now() + BACKUP_NUDGE_SNOOZE_MS;
    setBackupSnoozedUntil(until);
    void setUiNumber('backupNudgeSnoozedUntil', until);
  }, []);

  const activeFilters = useMemo<ActiveFilter[]>(() => {
    const list: ActiveFilter[] = [];
    if (collection) {
      list.push({ key: 'folder', label: collection, onRemove: () => setActiveCollection(null) });
    }
    if (tag) list.push({ key: 'tag', label: `#${tag}`, onRemove: () => setActiveTag(null) });
    if (sortMode !== DEFAULT_SORT) {
      list.push({
        key: 'sort',
        label: `Sort: ${sortLabel(sortMode)}`,
        onRemove: () => setSortMode(DEFAULT_SORT),
      });
    }
    return list;
  }, [collection, sortMode, tag]);

  // ---- list rendering -------------------------------------------------------

  const renderItem = useCallback(
    ({ item, index, section }: SectionListRenderItemInfo<SecretSummary[], ListSection>) =>
      columns === 1 ? (
        <EntryRow
          entry={item[0]}
          variant="grouped"
          isFirst={index === 0}
          isLast={index === section.data.length - 1}
          onOpen={openEntry}
          onCopy={copyEntry}
          onLongPress={openQuickActions}
        />
      ) : (
        <GridRow
          row={item}
          columns={columns}
          onOpen={openEntry}
          onCopy={copyEntry}
          onLongPress={openQuickActions}
        />
      ),
    [columns, copyEntry, openEntry, openQuickActions],
  );
  const renderSectionHeader = useCallback(
    ({ section }: { section: ListSection }) => <SectionHeader title={section.title} count={section.count} />,
    [],
  );
  const keyExtractor = useCallback((item: SecretSummary[]) => item[0].id, []);

  // ---- pieces -----------------------------------------------------------------

  const isEmptyVault = !isLoading && entries.length === 0;
  const canNudge = entries.length > 0 && !isSearching && !isFiltering;
  // One setup callout at a time. Priority: backup error > backups not set up > autofill.
  const backupBroken = !!backupError;
  const backupNotSetUp =
    backupOn === false && backupSnoozedUntil !== null && Date.now() >= backupSnoozedUntil;
  const showAutofillNudge = autofillNeedsSetup && nudgeDismissed === false;

  const nudge = !canNudge ? null : backupBroken ? (
    <Callout
      tone="danger"
      title={`Backup failed: ${backupError}`}
      body="Your latest changes aren’t backed up."
      actionLabel="Tap to fix"
      onAction={() => navigation.navigate('Backup')}
      style={styles.nudge}
    />
  ) : backupNotSetUp ? (
    <Callout
      icon="shield-checkmark-outline"
      title="Turn on automatic backups"
      body="Keep an encrypted copy of your vault in a folder you choose, so a lost phone doesn’t mean lost secrets."
      actionLabel="Set up backups"
      onAction={() => navigation.navigate('Backup')}
      onDismiss={snoozeBackupNudge}
      style={styles.nudge}
    />
  ) : showAutofillNudge ? (
    <Callout
      icon="key-outline"
      title="Fill passwords automatically"
      body="Secret Vault can offer your logins in apps and browsers, unlocked with your fingerprint or screen lock."
      actionLabel="Set up autofill"
      onAction={() => navigation.navigate('Settings')}
      onDismiss={dismissNudge}
      style={styles.nudge}
    />
  ) : null;

  // Animate rows appearing, leaving or moving (filters, sort, pin, delete/undo, imports)
  // and the setup callout coming and going. Skipped on the first render, the initial load,
  // while searching (every keystroke) and for long lists, where LayoutAnimation is costly.
  const hasNudge = !!nudge;
  const layoutSignature = useMemo(
    () =>
      sections.map((s) => `${s.key}:${s.data.map((r) => r.map((e) => e.id).join('+')).join(',')}`).join('|') +
      `#${hasNudge ? 1 : 0}`,
    [sections, hasNudge],
  );
  const rowCount = sections.reduce((sum, s) => sum + s.data.length, 0);
  const lastSignature = useRef<string | null>(null);
  if (lastSignature.current !== layoutSignature) {
    if (lastSignature.current !== null && !isLoading && !isSearching && rowCount <= MAX_ANIMATED_ROWS) {
      animateNextLayout('list');
    }
    lastSignature.current = layoutSignature;
  }

  const noResults = (
    <EmptyState
      icon="search-outline"
      title="No matches"
      body={
        trimmedQuery
          ? `Nothing matches "${trimmedQuery}"${isFiltering ? ' with the current filters' : ''}.`
          : 'Nothing matches the current filters.'
      }
    >
      <Button title="Clear search and filters" variant="secondary" onPress={clearSearchAndFilters} />
    </EmptyState>
  );

  const filterPanel = (
    <FilterPanel
      sortMode={sortMode}
      onSortChange={setSortMode}
      folders={folders}
      activeFolder={collection}
      onFolderChange={setActiveCollection}
      tags={allTags}
      activeTag={tag}
      onTagChange={setActiveTag}
      onReset={resetFilters}
      canReset={filterCount > 0}
    />
  );

  const listEndPadding = FAB_CLEARANCE + (hasPendingUndo ? UNDO_LIFT : 0);

  const list = (header: React.ReactElement | null, contentStyle: object) => (
    <SectionList<SecretSummary[], ListSection>
      style={styles.flex}
      contentContainerStyle={[contentStyle, { paddingBottom: listEndPadding }]}
      sections={sections}
      renderItem={renderItem}
      renderSectionHeader={renderSectionHeader}
      keyExtractor={keyExtractor}
      stickySectionHeadersEnabled={false}
      ListHeaderComponent={header ?? undefined}
      ListEmptyComponent={isLoading ? undefined : noResults}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
      contentInsetAdjustmentBehavior="automatic"
      initialNumToRender={14}
      windowSize={9}
      removeClippedSubviews={Platform.OS === 'android'}
    />
  );

  const overlays = (
    <>
      <NewEntryMenu visible={menuOpen} onClose={() => setMenuOpen(false)} onPick={pickKind} />
      <Sheet
        visible={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        footer={<Button title="Done" variant="secondary" onPress={() => setFiltersOpen(false)} />}
      >
        {filterPanel}
      </Sheet>
      <QuickActionsSheet
        entry={quickActionsId ? (entriesById.get(quickActionsId) ?? null) : null}
        onClose={closeQuickActions}
        onEdit={editDraft}
        onShowWifiQr={showWifiQr}
      />
    </>
  );

  const fab = isLoading ? null : codesMode ? (
    // With no codes yet, the empty state carries the add actions.
    hasAnyCodes ? (
      <Fab
        label="Add code"
        icon="qr-code-outline"
        accessibilityLabel="Add a 2FA code"
        onPress={scanCode}
        bottomOffset={hasPendingUndo ? UNDO_LIFT : 0}
      />
    ) : null
  ) : isEmptyVault ? null : (
    <Fab label="New" accessibilityLabel="New entry" onPress={openNew} bottomOffset={hasPendingUndo ? UNDO_LIFT : 0} />
  );

  const searchPlaceholder = codesMode ? 'Search 2FA codes' : 'Search vault';
  const codesList = (header: React.ReactElement | null, contentStyle: object) => (
    <CodesList
      entries={codeEntries}
      hasAnyCodes={hasAnyCodes}
      query={deferredQuery}
      header={header}
      contentStyle={contentStyle}
      endPadding={listEndPadding}
      onOpen={openEntry}
      onLongPress={openQuickActions}
      onScan={scanCode}
      onEnterKey={enterCodeKey}
      onClearSearch={clearSearch}
    />
  );

  // Loading: stay blank and calm behind the lock overlay (no empty-state flash).
  if (isLoading && entries.length === 0) {
    return <View style={styles.flex} />;
  }

  const topBar = useSearchBar ? (
    <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
      <SearchField
        ref={searchRef}
        variant="bar"
        value={searchQuery}
        onChangeText={setSearchQuery}
        placeholder={searchPlaceholder}
        leading={<VaultModeSwitch mode={mode} onChange={setMode} />}
        trailing={
          <>
            {canLock ? (
              <IconButton name="lock-closed-outline" label="Lock now" onPress={lockVault} color={colors.textSoft} />
            ) : null}
            <IconButton
              name="settings-outline"
              label="Settings"
              onPress={() => navigation.navigate('Settings')}
              color={colors.textSoft}
            />
          </>
        }
      />
    </View>
  ) : null;

  if (loadError && !isLoading) {
    return (
      <FadeIn style={styles.flex}>
        {topBar}
        <ScrollView
          contentContainerStyle={styles.emptyContent}
          contentInsetAdjustmentBehavior="automatic"
        >
          <EmptyState icon="alert-circle-outline" title="Couldn’t open your vault" body={loadError}>
            <Button title="Try again" icon="refresh" size="lg" onPress={() => void retryLoad()} />
          </EmptyState>
        </ScrollView>
        {overlays}
      </FadeIn>
    );
  }

  if (isEmptyVault && !codesMode) {
    return (
      <FadeIn style={styles.flex}>
        {topBar}
        <ScrollView
          contentContainerStyle={styles.emptyContent}
          contentInsetAdjustmentBehavior="automatic"
        >
          <EmptyState
            icon="shield-checkmark-outline"
            title="Your vault is empty"
            body="Add your first login. Everything stays on this device. Nothing is uploaded."
          >
            <Button
              title="Add a login"
              icon="add"
              size="lg"
              onPress={() => navigation.navigate('SecretEditor', { kind: 'login' })}
            />
            <Button
              title="Import from another app"
              variant="secondary"
              icon="download-outline"
              onPress={() => navigation.navigate('Import')}
            />
            <Button
              title="Restore from a backup"
              variant="secondary"
              icon="cloud-download-outline"
              onPress={openRestore}
            />
            <Button title="Add another type of item" variant="tertiary" onPress={openNew} />
          </EmptyState>
        </ScrollView>
        {overlays}
      </FadeIn>
    );
  }

  if (responsive.isExpanded) {
    return (
      <FadeIn style={styles.flex}>
        <View style={[styles.splitLayout, { maxWidth: responsive.pageMaxWidth }]}>
          <ScrollView
            style={styles.sidebar}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.sidebarContent}
          >
            <SearchField
              ref={searchRef}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={searchPlaceholder}
            />

            {codesMode ? null : (
              <>
                <View style={styles.sidebarGroup}>
                  <Text style={styles.sidebarTitle} accessibilityRole="header">
                    Types
                  </Text>
                  <SelectGroup>
                    <SelectRow
                      label="All items"
                      icon="albums-outline"
                      count={entries.length}
                      selected={!kind}
                      onPress={() => setActiveKind(null)}
                    />
                    {kindCounts.map(({ kind: k, count }) => (
                      <SelectRow
                        key={k}
                        label={ENTRY_TEMPLATES[k].title}
                        icon={ENTRY_TEMPLATES[k].icon as IconName}
                        count={count}
                        selected={kind === k}
                        onPress={() => setActiveKind(kind === k ? null : k)}
                      />
                    ))}
                  </SelectGroup>
                </View>

                {filterPanel}
              </>
            )}

            <Section title="Tools" style={styles.sidebarTools}>
              <ListRow
                title="Password health"
                icon="pulse-outline"
                onPress={() => navigation.navigate('PasswordHealth')}
              />
              <ListRow
                title="Backup & restore"
                icon="cloud-download-outline"
                onPress={() => navigation.navigate('Backup')}
              />
            </Section>
          </ScrollView>
          {codesMode ? codesList(null, styles.mainPaneContent) : list(nudge, styles.mainPaneContent)}
        </View>
        {fab}
        {overlays}
      </FadeIn>
    );
  }

  if (codesMode) {
    const codesHeader = useSearchBar ? null : (
      <View style={styles.toolbar}>
        <SearchField
          ref={searchRef}
          value={searchQuery}
          onChangeText={setSearchQuery}
          placeholder={searchPlaceholder}
        />
      </View>
    );
    return (
      <FadeIn style={styles.flex}>
        {topBar}
        {codesList(codesHeader, [
          styles.compactContent,
          responsive.isWide && { maxWidth: responsive.readableMaxWidth },
        ])}
        {fab}
        {overlays}
      </FadeIn>
    );
  }

  const header = (
    <View style={styles.toolbar}>
      {useSearchBar ? null : (
        <SearchField ref={searchRef} value={searchQuery} onChangeText={setSearchQuery} />
      )}
      <KindFilter
        kinds={kindCounts}
        total={entries.length}
        active={kind}
        onChange={setActiveKind}
        filterCount={filterCount}
        onOpenFilters={openFilters}
      />
      <ActiveFilterChips filters={activeFilters} />
      {nudge}
    </View>
  );

  return (
    <FadeIn style={styles.flex}>
      {topBar}
      {list(header, [
        styles.compactContent,
        responsive.isWide && { maxWidth: responsive.readableMaxWidth },
      ])}
      {fab}
      {overlays}
    </FadeIn>
  );
};

export default VaultListScreen;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  flex: { flex: 1 },
  headerActions: { flexDirection: 'row', alignItems: 'center' },
  topBar: {
    paddingHorizontal: metrics.gutter,
    paddingBottom: 4,
    backgroundColor: colors.background,
  },
  compactContent: {
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: metrics.gutter,
    paddingTop: 12,
  },
  emptyContent: {
    flexGrow: 1,
    justifyContent: 'center',
    width: '100%',
    maxWidth: metrics.maxContentWidth,
    alignSelf: 'center',
    padding: metrics.gutter,
  },
  toolbar: { gap: 8, marginBottom: 4 },
  nudge: { marginTop: 4 },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 4,
    marginTop: 20,
    marginBottom: 8,
  },
  sectionCount: { ...textStyles.caption, color: colors.textFaint },
  splitLayout: { flex: 1, width: '100%', alignSelf: 'center', flexDirection: 'row' },
  sidebar: {
    width: SIDEBAR_WIDTH,
    flexGrow: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
    borderRightColor: colors.borderSubtle,
  },
  sidebarContent: { padding: metrics.gutter, paddingBottom: 40, gap: 20 },
  sidebarGroup: { gap: 10 },
  sidebarTitle: { ...textStyles.sectionHeader, paddingHorizontal: 4 },
  sidebarTools: { marginBottom: 0 },
  mainPaneContent: { paddingHorizontal: 24, paddingTop: 12 },
  gridRow: { flexDirection: 'row', gap: 12, marginBottom: 12 },
  gridCell: { flex: 1, minWidth: 0 },
}));
