import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { EntryKind } from '../../types';
import { ENTRY_TEMPLATES } from '../../vault/templates';
import { FilterChip } from '../vault/FilterControls';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

type Props = {
  /** Kinds present in the vault, in display order, with their counts. */
  kinds: { kind: EntryKind; count: number }[];
  /** Number of entries in the vault (the "All" count). */
  total: number;
  active: EntryKind | null;
  onChange: (kind: EntryKind | null) => void;
  /** Folder/tag/sort filters currently set (badge on the Filters chip). */
  filterCount: number;
  onOpenFilters: () => void;
};

/**
 * The vault's one filter row: "All" plus one chip per kind present (hidden when
 * only one kind exists), then a "Filters" chip that opens sort/folders/tags.
 */
const KindFilter: React.FC<Props> = ({ kinds, total, active, onChange, filterCount, onOpenFilters }) => {
  const showKinds = kinds.length > 1;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.row}
    >
      {showKinds ? (
        <FilterChip
          label="All"
          count={total}
          selected={!active}
          onPress={() => onChange(null)}
          accessibilityLabel={`Show All, ${total} entries`}
        />
      ) : null}
      {showKinds
        ? kinds.map(({ kind, count }) => {
            const t = ENTRY_TEMPLATES[kind];
            return (
              <FilterChip
                key={kind}
                label={t.title}
                icon={t.icon as IconName}
                count={count}
                selected={active === kind}
                onPress={() => onChange(active === kind ? null : kind)}
                accessibilityLabel={`Show ${t.title}, ${count} ${count === 1 ? 'entry' : 'entries'}`}
              />
            );
          })
        : null}
      <FilterChip
        label="Filters"
        icon="options-outline"
        badge={filterCount}
        onPress={onOpenFilters}
        accessibilityLabel={
          filterCount > 0 ? `Filters, ${filterCount} active` : 'Filters: sort, folders and tags'
        }
      />
    </ScrollView>
  );
};

export default React.memo(KindFilter);

const styles = StyleSheet.create({
  // Vertical padding keeps the chips' 48 dp hit slop inside the scroll view.
  row: { gap: 8, paddingVertical: 4 },
});
