import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Pressable, ScrollView, Text } from 'react-native';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { EntryKind } from '../../types';
import { ENTRY_KIND_ORDER, ENTRY_TEMPLATES } from '../../vault/templates';
import { haptics } from '../ui/haptics';

type Props = { value: EntryKind; onChange: (kind: EntryKind) => void };

/** Compact, horizontally scrolling row of type chips (icon + name). */
const KindPicker: React.FC<Props> = ({ value, onChange }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
  <ScrollView
    horizontal
    showsHorizontalScrollIndicator={false}
    contentContainerStyle={styles.row}
    keyboardShouldPersistTaps="handled"
    accessibilityRole="radiogroup"
    accessibilityLabel="Type"
  >
    {ENTRY_KIND_ORDER.map((kind) => {
      const t = ENTRY_TEMPLATES[kind];
      const active = kind === value;
      return (
        <Pressable
          key={kind}
          onPress={() => {
            if (!active) haptics.selection();
            onChange(kind);
          }}
          accessibilityRole="radio"
          accessibilityLabel={t.title}
          accessibilityState={{ selected: active, checked: active }}
          hitSlop={{ top: 4, bottom: 4 }}
          style={({ pressed }) => [styles.chip, active && styles.active, pressed && styles.pressed]}
        >
          <Ionicons
            name={t.icon as React.ComponentProps<typeof Ionicons>['name']}
            size={18}
            color={active ? colors.onAccent : colors.textSoft}
          />
          <Text style={[styles.text, active && styles.activeText]} numberOfLines={1}>
            {t.title}
          </Text>
        </Pressable>
      );
    })}
  </ScrollView>
  );
};

export default React.memo(KindPicker);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  row: { gap: 8, paddingVertical: 4 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 40,
    paddingHorizontal: 14,
    borderRadius: radii.pill,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  active: { backgroundColor: colors.accent, borderColor: colors.accent },
  pressed: { opacity: 0.85 },
  text: { ...textStyles.callout, fontWeight: '600', color: colors.textSoft },
  activeText: { color: colors.onAccent },
}));
