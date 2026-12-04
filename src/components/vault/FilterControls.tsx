import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { Button, haptics, SegmentedControl } from '../ui';
import { ListSortMode } from './listLogic';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

export const SORT_OPTIONS: { value: ListSortMode; label: string; accessibilityLabel: string }[] = [
  { value: 'updated', label: 'Updated', accessibilityLabel: 'Recently updated' },
  { value: 'recent', label: 'Used', accessibilityLabel: 'Recently used' },
  { value: 'alphabetical', label: 'Name', accessibilityLabel: 'Name' },
  { value: 'created', label: 'Created', accessibilityLabel: 'Recently created' },
];

export const DEFAULT_SORT: ListSortMode = 'updated';

export function sortLabel(mode: ListSortMode): string {
  return SORT_OPTIONS.find((o) => o.value === mode)?.accessibilityLabel ?? mode;
}

/** Chip heights are 40 dp; the 4 dp hit slop takes the touch target to 48. */
const chipSlop = { top: 4, bottom: 4, left: 2, right: 2 } as const;

type FilterChipProps = {
  label: string;
  icon?: IconName;
  /** Small muted number after the label. */
  count?: number;
  /** Lime number badge (e.g. active filters). */
  badge?: number;
  selected?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
};

/** M3 filter chip (8 dp corners). Selected = tonal lime container with a check. */
export const FilterChip = React.memo(function FilterChip({
  label,
  icon,
  count,
  badge,
  selected,
  onPress,
  accessibilityLabel,
}: FilterChipProps) {
  const { colors } = useTheme();
  const styles = useStyles();
  const fg = selected ? colors.accent : colors.textSoft;
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      hitSlop={chipSlop}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!selected }}
      style={({ pressed }) => [styles.chip, selected && styles.chipSelected, pressed && styles.pressed]}
    >
      {selected ? (
        <Ionicons name="checkmark" size={18} color={fg} />
      ) : icon ? (
        <Ionicons name={icon} size={16} color={fg} />
      ) : null}
      <Text style={[styles.chipText, { color: fg }]} numberOfLines={1}>
        {label}
      </Text>
      {count !== undefined ? (
        <Text style={[styles.chipCount, selected && styles.chipCountSelected]}>{count}</Text>
      ) : null}
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge}</Text>
        </View>
      ) : null}
    </Pressable>
  );
});

/** Active filter with an (x): tap anywhere on it to remove the filter. */
export const RemovableChip = React.memo(function RemovableChip({
  label,
  onRemove,
}: {
  label: string;
  onRemove: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onRemove();
      }}
      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
      accessibilityRole="button"
      accessibilityLabel={`Remove filter ${label}`}
      style={({ pressed }) => [styles.removable, pressed && styles.pressed]}
    >
      <Text style={styles.removableText} numberOfLines={1}>
        {label}
      </Text>
      <Ionicons name="close" size={15} color={colors.textMuted} />
    </Pressable>
  );
});

export type ActiveFilter = { key: string; label: string; onRemove: () => void };

/** Small row of removable chips under the filter row. Renders nothing when empty. */
export const ActiveFilterChips: React.FC<{ filters: ActiveFilter[] }> = ({ filters }) => {
  const styles = useStyles();
  if (filters.length === 0) return null;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.activeRow}
      accessibilityLabel="Active filters"
    >
      {filters.map((f) => (
        <RemovableChip key={f.key} label={f.label} onRemove={f.onRemove} />
      ))}
    </ScrollView>
  );
};

type SelectRowProps = {
  label: string;
  icon?: IconName;
  count?: number;
  selected: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
};

/** Single-choice row with a checkmark (folders, and kinds in the sidebar). */
export const SelectRow = React.memo(function SelectRow({
  label,
  icon,
  count,
  selected,
  onPress,
  accessibilityLabel,
}: SelectRowProps) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (count !== undefined ? `${label}, ${count}` : label)}
      accessibilityState={{ selected }}
      android_ripple={{ color: colors.ripple }}
      style={({ pressed }) => [styles.selectRow, selected && styles.selectRowSelected, pressed && styles.pressed]}
    >
      {icon ? (
        <Ionicons name={icon} size={18} color={selected ? colors.accent : colors.textMuted} />
      ) : null}
      <Text style={[styles.selectLabel, selected && styles.selectLabelSelected]} numberOfLines={1}>
        {label}
      </Text>
      {count !== undefined ? <Text style={styles.selectCount}>{count}</Text> : null}
      <View style={styles.check}>
        {selected ? <Ionicons name="checkmark" size={20} color={colors.accent} /> : null}
      </View>
    </Pressable>
  );
});

/** Rounded card holding `SelectRow`s. */
export const SelectGroup: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const styles = useStyles();
  return <View style={styles.card}>{children}</View>;
};

type FilterPanelProps = {
  sortMode: ListSortMode;
  onSortChange: (mode: ListSortMode) => void;
  folders: { name: string; count: number }[];
  activeFolder: string | null;
  onFolderChange: (folder: string | null) => void;
  tags: string[];
  activeTag: string | null;
  onTagChange: (tag: string | null) => void;
  /** Shows "Reset filters" when something is set. */
  onReset?: () => void;
  canReset?: boolean;
};

/** Sort, folders and tags. Shown in the Filters sheet, or inline in the wide-window sidebar. */
export const FilterPanel: React.FC<FilterPanelProps> = ({
  sortMode,
  onSortChange,
  folders,
  activeFolder,
  onFolderChange,
  tags,
  activeTag,
  onTagChange,
  onReset,
  canReset,
}) => {
  const styles = useStyles();
  return (
  <View style={styles.panel}>
    <View style={styles.group}>
      <Text style={styles.groupTitle} accessibilityRole="header">
        Sort by
      </Text>
      <SegmentedControl
        options={SORT_OPTIONS}
        value={sortMode}
        onChange={onSortChange}
        accessibilityLabel="Sort by"
      />
    </View>

    {folders.length > 0 ? (
      <View style={styles.group}>
        <Text style={styles.groupTitle} accessibilityRole="header">
          Folders
        </Text>
        <SelectGroup>
          <SelectRow
            label="All folders"
            icon="folder-open-outline"
            selected={!activeFolder}
            onPress={() => onFolderChange(null)}
          />
          {folders.map((f) => (
            <SelectRow
              key={f.name}
              label={f.name}
              icon="folder-outline"
              count={f.count}
              selected={activeFolder === f.name}
              onPress={() => onFolderChange(activeFolder === f.name ? null : f.name)}
            />
          ))}
        </SelectGroup>
      </View>
    ) : null}

    {tags.length > 0 ? (
      <View style={styles.group}>
        <Text style={styles.groupTitle} accessibilityRole="header">
          Tags
        </Text>
        <View style={styles.tagWrap}>
          {tags.map((tag) => (
            <FilterChip
              key={tag}
              label={`#${tag}`}
              selected={activeTag === tag}
              onPress={() => onTagChange(activeTag === tag ? null : tag)}
            />
          ))}
        </View>
      </View>
    ) : null}

    {onReset && canReset ? (
      <Button title="Reset filters" variant="secondary" icon="refresh" onPress={onReset} />
    ) : null}
  </View>
  );
};

const useStyles = makeStyles(({ colors, textStyles }) => ({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: 'transparent',
    borderWidth: 1,
    borderColor: colors.outline,
  },
  chipSelected: { backgroundColor: colors.accentTintStrong, borderColor: 'transparent' },
  pressed: { opacity: 0.8 },
  chipText: { ...textStyles.labelSmall },
  chipCount: { ...textStyles.caption, color: colors.textFaint },
  chipCountSelected: { color: colors.accent, opacity: 0.8 },
  // minHeight + padding (not a fixed height) so the number isn't clipped at large font sizes.
  badge: {
    minWidth: 20,
    minHeight: 20,
    borderRadius: 999,
    paddingHorizontal: 5,
    paddingVertical: 1,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { ...textStyles.caption, color: colors.onAccent, fontWeight: '800' },
  // Padding keeps the chips' hit slop (48 dp) inside the scroll view.
  activeRow: { gap: 8, paddingVertical: 6 },
  removable: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 36,
    paddingLeft: 12,
    paddingRight: 10,
    borderRadius: 8,
    backgroundColor: colors.infoBg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.infoBorder,
  },
  removableText: { ...textStyles.labelSmall, maxWidth: 200 },
  selectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 8,
  },
  selectRowSelected: { backgroundColor: colors.accentTintSubtle },
  selectLabel: { ...textStyles.body, flex: 1, minWidth: 0 },
  selectLabelSelected: { fontWeight: '700' },
  selectCount: { ...textStyles.footnote, color: colors.textFaint },
  check: { width: 28, alignItems: 'center' },
  panel: { gap: 20 },
  group: { gap: 10 },
  groupTitle: { ...textStyles.sectionHeader, paddingHorizontal: 4 },
  card: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderSubtle,
    overflow: 'hidden',
  },
  tagWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
}));
