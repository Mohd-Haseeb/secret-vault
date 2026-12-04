import Ionicons from '@expo/vector-icons/Ionicons';
import React, { useEffect, useRef } from 'react';
import { Animated, Pressable, StyleProp, ViewStyle } from 'react-native';
import { MIN_TOUCH, touchHitSlop } from '../theme';
import { makeStyles, useTheme } from '../theming';
import { motion, useReducedMotion, usePressFeedback } from './ui/motion';

type Props = {
  name: React.ComponentProps<typeof Ionicons>['name'];
  label: string;
  onPress: () => void;
  color?: string;
  size?: number;
  disabled?: boolean;
  /** Toggle state (e.g. a torch button). */
  selected?: boolean;
  style?: StyleProp<ViewStyle>;
};

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const IconButton: React.FC<Props> = ({
  name,
  label,
  onPress,
  color,
  size = 22,
  disabled,
  selected,
  style,
}) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const tint = color ?? colors.textSoft;
  const { scale, pressed, handlers } = usePressFeedback(motion.press.icon);
  const reduced = useReducedMotion();
  // Pop the glyph whenever the icon swaps (e.g. pin <-> pin-outline).
  const pop = useRef(new Animated.Value(1)).current;
  const lastName = useRef(name);
  useEffect(() => {
    if (lastName.current === name) return;
    lastName.current = name;
    if (reduced) return;
    pop.setValue(motion.popFrom);
    Animated.spring(pop, { toValue: 1, ...motion.springPop, useNativeDriver: true }).start();
  }, [name, reduced, pop]);
  return (
  <AnimatedPressable
    {...handlers}
    accessibilityRole="button"
    accessibilityLabel={label}
    accessibilityState={selected === undefined ? { disabled: !!disabled } : { disabled: !!disabled, selected }}
    hitSlop={touchHitSlop}
    onPress={onPress}
    disabled={disabled}
    style={[
      styles.button,
      pressed && styles.pressed,
      disabled && styles.disabled,
      style,
      { transform: [{ scale }] },
    ]}
  >
    <Animated.View style={{ transform: [{ scale: pop }], opacity: pop.interpolate({ inputRange: [motion.popFrom, 1], outputRange: [0.4, 1], extrapolate: 'clamp' }) }}>
      <Ionicons name={name} size={size} color={tint} />
    </Animated.View>
  </AnimatedPressable>
  );
};

export default React.memo(IconButton);

const useStyles = makeStyles(({ colors }) => ({
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
  },
  pressed: { backgroundColor: colors.pressedOverlayStrong },
  disabled: { opacity: 0.4 },
}));
