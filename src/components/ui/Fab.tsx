import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { makeStyles, useTheme } from '../../theming';
import { haptics } from './haptics';
import { motion, usePressFeedback, useReducedMotion } from './motion';

type Props = {
  label: string;
  /** Screen-reader label when it should differ from the visible text. */
  accessibilityLabel?: string;
  icon?: React.ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  /** Shows the label next to the icon (extended FAB). */
  extended?: boolean;
  /** Extra distance from the bottom (e.g. above an undo banner). */
  bottomOffset?: number;
};

/** Floating primary action, bottom-right (thumb zone). One per screen. */
const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const Fab: React.FC<Props> = ({ label, accessibilityLabel, icon = 'add', onPress, extended = true, bottomOffset = 0 }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { scale, handlers } = usePressFeedback(motion.press.fab);
  const reduced = useReducedMotion();
  // Entrance: scale/fade in when the FAB mounts (e.g. after the list appears).
  const appear = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) {
      appear.setValue(1);
      return;
    }
    Animated.timing(appear, {
      toValue: 1,
      duration: motion.duration.medium,
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    }).start();
  }, [appear, reduced]);
  return (
    <AnimatedPressable
      {...handlers}
      onPress={() => {
        haptics.light();
        onPress();
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      style={[
        styles.fab,
        extended ? styles.extended : styles.round,
        // Right inset: in landscape the navigation bar or a cutout can sit on the side.
        { bottom: Math.max(insets.bottom, 16) + 16 + bottomOffset, right: insets.right + 20 },
        {
          opacity: appear,
          transform: [
            { scale: Animated.multiply(scale, appear.interpolate({ inputRange: [0, 1], outputRange: [0.8, 1] })) },
          ],
        },
      ]}
    >
      <Ionicons name={icon} size={24} color={colors.onAccent} />
      {extended ? <Text style={styles.text} maxFontSizeMultiplier={1.3}>{label}</Text> : null}
    </AnimatedPressable>
  );
};

export default Fab;

const useStyles = makeStyles(({ colors, textStyles, dark }) => ({
  fab: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 56,
    borderRadius: 18,
    backgroundColor: colors.accent,
    elevation: 6,
    shadowColor: '#000',
    // Lighter on the light theme: a 0.35 black shadow reads as a smudge on white.
    shadowOpacity: dark ? 0.35 : 0.22,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  extended: { paddingHorizontal: 20 },
  round: { width: 56 },
  text: { ...textStyles.label, color: colors.onAccent },
}));
