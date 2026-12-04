import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef } from 'react';
import { Animated, Pressable } from 'react-native';
import { makeStyles, useTheme } from '../../theming';
import { haptics } from './haptics';
import { dur, motion, useReducedMotion } from './motion';

type Props = {
  value: boolean;
  onValueChange?: (value: boolean) => void;
  disabled?: boolean;
  /** Set when a parent row already exposes the switch to screen readers. */
  hiddenFromAccessibility?: boolean;
  accessibilityLabel?: string;
};

const TRACK_W = 52;
const TRACK_H = 32;

/**
 * Material 3 switch: 52×32 track, thumb grows from 16 to 24 dp when on and
 * shows a check, so state never relies on colour alone.
 */
const Switch: React.FC<Props> = ({
  value,
  onValueChange,
  disabled,
  hiddenFromAccessibility,
  accessibilityLabel,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(progress, {
      toValue: value ? 1 : 0,
      duration: dur(motion.duration.short + 40, reduced),
      easing: motion.easing.standard,
      useNativeDriver: false,
    }).start();
  }, [value, progress, reduced]);

  const thumbSize = progress.interpolate({ inputRange: [0, 1], outputRange: [16, 24] });
  const left = progress.interpolate({ inputRange: [0, 1], outputRange: [8, TRACK_W - 4 - 24] });
  const trackColor = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [colors.surfaceRaised, colors.accent],
  });
  const borderColor = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [colors.textFaint, colors.accent],
  });
  const thumbColor = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [colors.textFaint, colors.onAccent],
  });

  return (
    <Pressable
      onPress={() => {
        haptics.selection();
        onValueChange?.(!value);
      }}
      disabled={disabled || !onValueChange}
      hitSlop={8}
      accessible={!hiddenFromAccessibility}
      importantForAccessibility={hiddenFromAccessibility ? 'no-hide-descendants' : 'auto'}
      accessibilityElementsHidden={hiddenFromAccessibility}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled: !!disabled }}
      style={disabled ? styles.disabled : undefined}
    >
      <Animated.View style={[styles.track, { backgroundColor: trackColor, borderColor }]}>
        <Animated.View
          style={[
            styles.thumb,
            {
              width: thumbSize,
              height: thumbSize,
              borderRadius: 12,
              left,
              top: Animated.divide(Animated.subtract(TRACK_H - 4, thumbSize), 2),
              backgroundColor: thumbColor,
            },
          ]}
        >
          {value ? <Ionicons name="checkmark" size={16} color={colors.accent} /> : null}
        </Animated.View>
      </Animated.View>
    </Pressable>
  );
};

export default React.memo(Switch);

const useStyles = makeStyles(() => ({
  track: {
    width: TRACK_W,
    height: TRACK_H,
    borderRadius: TRACK_H / 2,
    borderWidth: 2,
  },
  thumb: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  disabled: { opacity: 0.38 },
}));
