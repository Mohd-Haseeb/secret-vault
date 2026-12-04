import React, { useEffect, useRef, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { radii } from '../../theme';
import { makeStyles } from '../../theming';
import { haptics } from './haptics';
import { dur, motion, useReducedMotion } from './motion';

type Option<T extends string | number> = { value: T; label: string; accessibilityLabel?: string };

type Props<T extends string | number> = {
  options: Option<T>[];
  /** A value that matches no option (or null/undefined) selects nothing. */
  value: T | null | undefined;
  onChange: (value: T) => void;
  accessibilityLabel?: string;
};

/** Pick one of 2-5 short options (sort order, timeouts, lengths). */
function SegmentedControl<T extends string | number>({ options, value, onChange, accessibilityLabel }: Props<T>) {
  const styles = useStyles();
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const matched = options.findIndex((o) => o.value === value);
  const hasSelection = matched >= 0;
  const index = Math.max(0, matched);
  const segmentWidth = options.length ? Math.max(0, width - TRACK_PADDING * 2) / options.length : 0;
  const x = useRef(new Animated.Value(index * segmentWidth)).current;
  // The indicator fades out (instead of resting on a wrong option) when the
  // value matches no option, e.g. a stepper length that isn't a preset.
  const shown = useRef(new Animated.Value(hasSelection ? 1 : 0)).current;
  const wasSelected = useRef(hasSelection);
  const prevSegmentWidth = useRef(segmentWidth);
  useEffect(() => {
    // First layout (width 0 -> measured) places the indicator without sliding in from the left.
    const justMeasured = prevSegmentWidth.current === 0 && segmentWidth > 0;
    prevSegmentWidth.current = segmentWidth;
    const comingBack = (hasSelection && !wasSelected.current) || justMeasured;
    wasSelected.current = hasSelection;
    if (!hasSelection) {
      Animated.timing(shown, {
        toValue: 0,
        duration: dur(motion.duration.short, reduced),
        easing: motion.easing.standard,
        useNativeDriver: true,
      }).start();
      return;
    }
    if (comingBack) {
      // Reappear in place rather than sliding from a stale position.
      x.stopAnimation();
      x.setValue(index * segmentWidth);
    } else {
      Animated.timing(x, {
        toValue: index * segmentWidth,
        duration: dur(motion.duration.medium, reduced),
        easing: motion.easing.standard,
        useNativeDriver: true,
      }).start();
    }
    Animated.timing(shown, {
      toValue: 1,
      duration: dur(motion.duration.short, reduced),
      easing: motion.easing.standard,
      useNativeDriver: true,
    }).start();
  }, [hasSelection, index, segmentWidth, reduced, x, shown]);
  return (
    <View
      style={styles.track}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
    >
      {segmentWidth > 0 ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.indicator,
            { width: segmentWidth, opacity: shown, transform: [{ translateX: x }] },
          ]}
        />
      ) : null}
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <Pressable
            key={String(o.value)}
            // 40 dp segment + 4 dp above and below = 48 dp touch target.
            hitSlop={{ top: 4, bottom: 4 }}
            onPress={() => {
              if (!selected) haptics.selection();
              onChange(o.value);
            }}
            accessibilityRole="radio"
            accessibilityState={{ selected, checked: selected }}
            accessibilityLabel={o.accessibilityLabel ?? o.label}
            style={[styles.segment, segmentWidth === 0 && selected && styles.selected]}
          >
            <Text style={[styles.text, selected && styles.selectedText]} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default SegmentedControl;

const TRACK_PADDING = 3;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  track: {
    flexDirection: 'row',
    backgroundColor: colors.surfaceRaised,
    borderRadius: radii.pill,
    padding: TRACK_PADDING,
    borderWidth: 1,
    borderColor: colors.outline,
  },
  segment: {
    flex: 1,
    minHeight: 40,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  selected: { backgroundColor: colors.accent },
  indicator: {
    position: 'absolute',
    top: TRACK_PADDING,
    bottom: TRACK_PADDING,
    left: TRACK_PADDING,
    borderRadius: radii.pill,
    backgroundColor: colors.accent,
  },
  text: { ...textStyles.callout, fontWeight: '600' },
  selectedText: { color: colors.onAccent, fontWeight: '700' },
}));
