import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, LayoutAnimation, Platform, UIManager } from 'react-native';

/**
 * Motion tokens (Material 3 "standard" and "emphasized" curves). Every animation
 * in the app uses these so things move the same way everywhere. Keep motion
 * short and functional: it explains where something came from or went.
 */
export const motion = {
  duration: {
    /** Small state changes: press feedback, chips, icons. */
    short: 120,
    /** Toasts, banners, fades, content swaps. */
    medium: 220,
    /** Sheets and larger surfaces entering. */
    long: 320,
    /** Exits are a little faster than entrances. */
    exit: 180,
    /** Stack screen push/pop (native-stack `animationDuration`). */
    screen: 280,
  },
  easing: {
    standard: Easing.bezier(0.2, 0, 0, 1),
    decelerate: Easing.bezier(0.05, 0.7, 0.1, 1),
    accelerate: Easing.bezier(0.3, 0, 0.8, 0.15),
  },
  /** Spring for sheets and press-release (no visible bounce). */
  spring: { damping: 26, stiffness: 260, mass: 1 },
  /** Bouncy spring for a glyph that swaps (icon button pin/unpin). */
  springPop: { damping: 11, stiffness: 260, mass: 1 },
  /** Scale at the start of a glyph pop. */
  popFrom: 0.55,
  /** How far content travels when it slides in (dp). */
  offset: 16,
  /** Scale while a card or row is pressed. */
  pressedScale: 0.98,
  /**
   * Press scales by size: the bigger the surface, the smaller the change
   * (`usePressFeedback(motion.press.x)`). Rows 0.985, buttons/cards 0.98,
   * chips 0.96, the FAB 0.94, icon buttons 0.9.
   */
  press: { row: 0.985, button: 0.98, chip: 0.96, fab: 0.94, icon: 0.9 },
} as const;

let reduceMotion = false;
const listeners = new Set<(value: boolean) => void>();
let subscribed = false;

function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  AccessibilityInfo.isReduceMotionEnabled?.()
    .then((value) => {
      reduceMotion = !!value;
      listeners.forEach((l) => l(reduceMotion));
    })
    .catch(() => {});
  AccessibilityInfo.addEventListener?.('reduceMotionChanged', (value: boolean) => {
    reduceMotion = !!value;
    listeners.forEach((l) => l(reduceMotion));
  });
}

/** Current "Remove animations" / "Reduce motion" system setting (no hook). */
export function isReduceMotionEnabled(): boolean {
  ensureSubscribed();
  return reduceMotion;
}

/** True when the user asked the OS to reduce or remove animations. */
export function useReducedMotion(): boolean {
  ensureSubscribed();
  const [value, setValue] = useState(reduceMotion);
  useEffect(() => {
    listeners.add(setValue);
    setValue(reduceMotion);
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return value;
}

/** Duration helper: 0 when reduced motion is on. */
export function dur(ms: number, reduced: boolean): number {
  return reduced ? 0 : ms;
}

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  // No-op on the New Architecture (always on); needed on the old one.
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/**
 * Animate the next layout change (rows appearing, disappearing or moving).
 * Call right before the state update. Skipped when reduced motion is on, and on iOS: React
 * Native 0.88 runs these only there (`enableLayoutAnimationsOnIOS`), where they also catch
 * whatever else changes in the same update, such as a screen or sheet closing.
 */
export function animateNextLayout(kind: 'list' | 'expand' = 'list') {
  if (Platform.OS === 'ios' || isReduceMotionEnabled()) return;
  LayoutAnimation.configureNext(
    kind === 'expand'
      ? LayoutAnimation.create(motion.duration.medium, 'easeInEaseOut', 'opacity')
      : {
          duration: motion.duration.medium,
          create: { type: 'easeInEaseOut', property: 'opacity' },
          update: { type: 'easeInEaseOut' },
          delete: { type: 'easeInEaseOut', property: 'opacity' },
        },
  );
}

/**
 * Press feedback: a native-driven scale plus a `pressed` flag for styles that
 * can't be animated natively (corner radius). Spread `handlers` on a Pressable
 * (or an Animated.createAnimatedComponent(Pressable)) and put `{ transform:
 * [{ scale }] }` in its style.
 */
export function usePressFeedback(to: number = motion.pressedScale) {
  const reduced = useReducedMotion();
  const scale = useRef(new Animated.Value(1)).current;
  const [pressed, setPressed] = useState(false);
  const run = useCallback(
    (value: number, ms: number) => {
      if (reduced) {
        scale.setValue(1);
        return;
      }
      Animated.timing(scale, {
        toValue: value,
        duration: ms,
        easing: motion.easing.standard,
        useNativeDriver: true,
      }).start();
    },
    [reduced, scale],
  );
  const handlers = useMemo(
    () => ({
      onPressIn: () => {
        setPressed(true);
        run(to, motion.duration.short);
      },
      onPressOut: () => {
        setPressed(false);
        run(1, motion.duration.short);
      },
    }),
    [run, to],
  );
  return { scale, pressed, handlers };
}
