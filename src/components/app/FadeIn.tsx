import React, { useEffect, useRef } from 'react';
import { Animated, StyleProp, ViewStyle } from 'react-native';
import { dur, motion, useReducedMotion } from '../ui/motion';

type Props = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Slide up a few dp while fading in. */
  rise?: boolean;
  /** Scale up from 0.85 while fading in (chips, badges). */
  pop?: boolean;
  /** Render fully visible with no animation. */
  immediate?: boolean;
  delay?: number;
  duration?: number;
};

/** Fades (and optionally lifts) its children in once, when it mounts. Instant under reduced motion. */
const FadeIn: React.FC<Props> = ({ children, style, rise, pop, immediate, delay = 0, duration = motion.duration.medium }) => {
  const reduced = useReducedMotion();
  const progress = useRef(new Animated.Value(reduced || immediate ? 1 : 0)).current;
  useEffect(() => {
    if (reduced || immediate) {
      progress.setValue(1);
      return;
    }
    const anim = Animated.timing(progress, {
      toValue: 1,
      duration: dur(duration, reduced),
      delay,
      easing: motion.easing.decelerate,
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reduced]);
  return (
    <Animated.View
      style={[
        style,
        {
          opacity: progress,
          transform: [
            ...(rise
              ? [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [motion.offset / 2, 0] }) }]
              : []),
            ...(pop ? [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) }] : []),
          ],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
};

export default FadeIn;
