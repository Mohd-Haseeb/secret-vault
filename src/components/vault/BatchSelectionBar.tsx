import React from 'react';
import { Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { layout, MIN_TOUCH, radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { Button, haptics } from '../ui';
import { motion, usePressFeedback } from '../ui/motion';

type Props = {
  selectedCount: number;
  allSelected: boolean;
  busy?: boolean;
  bottomOffset?: number;
  onToggleSelectAll: () => void;
  onMove: () => void;
  onDelete: () => void;
  onDone: () => void;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const BarTextAction: React.FC<{
  label: string;
  onPress: () => void;
  disabled?: boolean;
  accent?: boolean;
}> = ({ label, onPress, disabled, accent }) => {
  const styles = useStyles();
  const { scale, pressed, handlers } = usePressFeedback(motion.press.button);
  return (
    <AnimatedPressable
      {...handlers}
      onPress={() => {
        haptics.selection();
        onPress();
      }}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      style={[
        styles.textAction,
        pressed && !disabled && styles.textActionPressed,
        disabled && styles.disabled,
        { transform: [{ scale }] },
      ]}
    >
      <Text style={[styles.textActionLabel, accent && styles.textActionAccent]} numberOfLines={1}>
        {label}
      </Text>
    </AnimatedPressable>
  );
};

/** Bottom action bar shown while multi-selecting vault entries. */
const BatchSelectionBar: React.FC<Props> = ({
  selectedCount,
  allSelected,
  busy,
  bottomOffset = 0,
  onToggleSelectAll,
  onMove,
  onDelete,
  onDone,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const hasSelection = selectedCount > 0;

  return (
    <View
      style={[
        styles.container,
        {
          paddingBottom: Math.max(insets.bottom, 12) + bottomOffset,
          paddingLeft: Math.max(layout.gutter, insets.left),
          paddingRight: Math.max(layout.gutter, insets.right),
          borderTopColor: colors.borderSubtle,
        },
      ]}
    >
      <View style={styles.inner}>
        <View style={styles.topRow}>
          <Text style={styles.count} accessibilityLiveRegion="polite">
            {selectedCount === 1 ? '1 selected' : `${selectedCount} selected`}
          </Text>
          <View style={styles.topActions}>
            <BarTextAction
              label={allSelected ? 'Deselect all' : 'Select all'}
              onPress={onToggleSelectAll}
              disabled={busy}
              accent
            />
            <BarTextAction label="Done" onPress={onDone} disabled={busy} />
          </View>
        </View>
        <View style={styles.actionsRow}>
          <Button
            title="Move"
            icon="folder-outline"
            variant="secondary"
            onPress={onMove}
            disabled={!hasSelection || busy}
            style={styles.actionButton}
          />
          <Button
            title="Delete"
            icon="trash-outline"
            variant="destructive"
            onPress={onDelete}
            disabled={!hasSelection || busy}
            loading={busy}
            style={styles.actionButton}
          />
        </View>
      </View>
    </View>
  );
};

export default BatchSelectionBar;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  container: {
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
  },
  inner: {
    width: '100%',
    maxWidth: layout.maxContentWidth,
    alignSelf: 'center',
    gap: 8,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  count: {
    ...textStyles.headline,
    flexShrink: 1,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  textAction: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: 10,
    borderRadius: radii.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textActionPressed: {
    backgroundColor: colors.pressedOverlayStrong,
  },
  disabled: {
    opacity: 0.45,
  },
  textActionLabel: {
    ...textStyles.label,
    color: colors.textSoft,
  },
  textActionAccent: {
    color: colors.accent,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  actionButton: {
    flex: 1,
  },
}));
