import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { haptics } from '../ui';
import { motion, usePressFeedback } from '../ui/motion';

export type VaultMode = 'passwords' | 'codes';

type Props = {
  mode: VaultMode;
  onChange: (mode: VaultMode) => void;
};

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const SEGMENTS: { mode: VaultMode; label: string; icon: IconName; iconOff: IconName }[] = [
  { mode: 'passwords', label: 'Passwords', icon: 'key', iconOff: 'key-outline' },
  { mode: 'codes', label: '2FA codes', icon: 'shield-checkmark', iconOff: 'shield-checkmark-outline' },
];

/** Segment size: the pair fits in the header and in the Android search bar. */
const SEGMENT_W = 44;
const SEGMENT_H = 36;
/** Extends each segment's touch area to 48 dp (DESIGN: touch targets). */
const HIT_SLOP = { top: 6, bottom: 6, left: 2, right: 2 };

const Segment: React.FC<{
  label: string;
  icon: IconName;
  selected: boolean;
  onPress: () => void;
}> = ({ label, icon, selected, onPress }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const { scale, handlers } = usePressFeedback(motion.press.icon);
  return (
    <Pressable
      onPress={onPress}
      {...handlers}
      hitSlop={HIT_SLOP}
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
    >
      <Animated.View style={[styles.segment, selected && styles.selected, { transform: [{ scale }] }]}>
        <Ionicons name={icon} size={18} color={selected ? colors.onAccent : colors.textSoft} />
        {selected ? (
          <Text style={styles.selectedText} numberOfLines={1} maxFontSizeMultiplier={1.2}>
            {label}
          </Text>
        ) : null}
      </Animated.View>
    </Pressable>
  );
};

/**
 * Top-left switch between the vault list ("Passwords") and the authenticator
 * view ("2FA codes"). Icons, plus the selected segment's text label so it isn't
 * icon-only; the selected segment is filled lime with a filled icon (not colour alone),
 * and each segment is a labelled tab for screen readers.
 */
const VaultModeSwitch: React.FC<Props> = ({ mode, onChange }) => {
  const styles = useStyles();
  return (
    <View style={styles.track} accessibilityRole="tablist">
      {SEGMENTS.map((segment) => {
        const selected = segment.mode === mode;
        return (
          <Segment
            key={segment.mode}
            label={segment.label}
            icon={selected ? segment.icon : segment.iconOff}
            selected={selected}
            onPress={() => {
              if (selected) return;
              haptics.selection();
              onChange(segment.mode);
            }}
          />
        );
      })}
    </View>
  );
};

export default React.memo(VaultModeSwitch);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  track: {
    flexDirection: 'row',
    padding: 2,
    gap: 2,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: colors.outline,
    backgroundColor: colors.surfaceRaised,
  },
  segment: {
    minWidth: SEGMENT_W,
    height: SEGMENT_H,
    paddingHorizontal: 11,
    flexDirection: 'row',
    gap: 6,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selected: { backgroundColor: colors.accent },
  selectedText: { ...textStyles.labelSmall, color: colors.onAccent },
}));
