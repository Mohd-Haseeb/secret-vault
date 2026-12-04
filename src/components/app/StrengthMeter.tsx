import React, { useEffect, useRef, useState } from "react";
import { Animated, StyleSheet, Text, View } from "react-native";
import { makeStyles, useTheme } from "../../theming";
import { estimatePasswordStrength } from "../../vault/vaultHelpers";
import { dur, motion, useReducedMotion } from "../ui/motion";

/** One segment: its fill grows from the left when it becomes active, shrinks when not. */
const Segment: React.FC<{
  active: boolean;
  tint: Animated.AnimatedInterpolation<string>;
}> = ({ active, tint }) => {
  const styles = useStyles();
  const reduced = useReducedMotion();
  const fill = useRef(new Animated.Value(active ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(fill, {
      toValue: active ? 1 : 0,
      duration: dur(motion.duration.medium, reduced),
      easing: motion.easing.standard,
      useNativeDriver: true,
    }).start();
  }, [active, reduced, fill]);
  return (
    <View style={styles.bar}>
      {/* Native driver on the wrapper (grow/fade), JS driver on the inner colour layer. */}
      <Animated.View
        style={[styles.fill, { opacity: fill, transform: [{ scaleX: fill }] }]}
      >
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: tint }]}
        />
      </Animated.View>
    </View>
  );
};

/** Colour that eases between strength colours (JS driver: colours can't run natively). */
function useAnimatedTint(
  target: string,
): Animated.AnimatedInterpolation<string> {
  const reduced = useReducedMotion();
  const from = useRef(target);
  const to = useRef(target);
  const progress = useRef(new Animated.Value(1)).current;
  const [pair, setPair] = useState<[string, string]>([target, target]);
  useEffect(() => {
    if (to.current === target) return;
    const start = to.current;
    from.current = start;
    to.current = target;
    setPair([start, target]);
    progress.stopAnimation();
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: dur(motion.duration.medium, reduced),
      easing: motion.easing.standard,
      useNativeDriver: false,
    }).start();
  }, [target, reduced, progress]);
  return progress.interpolate({ inputRange: [0, 1], outputRange: pair });
}

/** Four-segment strength bar with a text label (the label carries the meaning, not the colour). */
const StrengthMeter: React.FC<{ password: string }> = ({ password }) => {
  const { colors } = useTheme();
  const styles = useStyles();
  const scoreColors = [
    colors.error,
    colors.error,
    colors.warning,
    colors.success,
    colors.success,
  ];
  const { score, label, hint } = estimatePasswordStrength(password);
  const filled = password ? Math.max(1, score) : 0;
  const tintTarget = password ? scoreColors[score] : colors.textFaint;
  const tint = useAnimatedTint(tintTarget);
  return (
    <View>
      <View
        style={styles.wrap}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={
          password
            ? `Password strength: ${label}${hint ? `. ${hint}` : ""}`
            : "Password strength: no password"
        }
        accessibilityValue={{ min: 0, max: 4, now: password ? score : 0 }}
      >
        <View style={styles.bars}>
          {[0, 1, 2, 3].map((i) => (
            <Segment key={i} active={i < filled} tint={tint} />
          ))}
        </View>
        <Animated.Text
          style={[styles.label, { color: tint }]}
          numberOfLines={1}
        >
          {password ? label : "No password"}
        </Animated.Text>
      </View>
      {hint ? (
        <Text style={styles.hint}>{hint}. Pick something else.</Text>
      ) : null}
    </View>
  );
};

export default React.memo(StrengthMeter);

const useStyles = makeStyles(({ colors, textStyles }) => ({
  wrap: { flexDirection: "row", alignItems: "center", gap: 12 },
  bars: { flex: 1, flexDirection: "row", gap: 4 },
  bar: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.surfaceRaised,
    overflow: "hidden",
  },
  fill: {
    ...StyleSheet.absoluteFill,
    borderRadius: 3,
    transformOrigin: "left",
  },
  hint: { ...textStyles.footnote, color: colors.error, marginTop: 6 },
  label: { ...textStyles.caption, minWidth: 84, textAlign: "right" },
}));
