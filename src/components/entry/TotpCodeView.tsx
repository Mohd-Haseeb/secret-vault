import { useIsFocused } from '@react-navigation/native';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { monoFont } from '../../theme';
import { makeStyles, useTheme } from '../../theming';
import { TotpParams } from '../../types';
import { formatTotpCode, generateTotp } from '../../vault/vaultHelpers';
import { dur, motion, useReducedMotion } from '../ui/motion';
import { totpSpokenLabel, totpWindow } from './totpWindow';

const RING = 40;
const STROKE = 3;
const RADIUS = (RING - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export type TotpState = { code: string; secondsRemaining: number; period: number };

/**
 * Live TOTP state. Ticks on each whole second while the screen is focused (no
 * timer while another screen covers it); the code itself (base32 decode + HMAC)
 * is only recomputed when the time step changes, not every second.
 */
export function useTotp(params: TotpParams): TotpState {
  const [now, setNow] = useState(() => Date.now());
  const isFocused = useIsFocused();

  useEffect(() => {
    if (!isFocused) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      // Next whole second, so the countdown and code change on time.
      timer = setTimeout(tick, 1000 - (current % 1000) + 5);
    };
    tick();
    return () => clearTimeout(timer);
  }, [params, isFocused]);

  const { counter, secondsRemaining } = totpWindow(now, params.period);
  // `now` is read only to pick the step; the code is the same for the whole step.
  const code = useMemo(
    () => generateTotp(params, counter * params.period * 1000).code,
    [params, counter],
  );
  return { code, secondsRemaining, period: params.period };
}

type DisplayProps = TotpState & {
  /** Smaller code, for inline previews (editor). */
  compact?: boolean;
  /**
   * Own accessibility element ("2FA code 1 2 3 …"). Turn off when a parent
   * control already speaks the code (e.g. the detail screen's copy row).
   */
  accessible?: boolean;
};

/**
 * The code ("123 456") with a countdown ring showing the seconds left. The ring
 * steps once per second with the countdown (no per-frame JS animation). Turns
 * amber in the last 5 seconds (the number is always shown too, so colour is
 * never the only signal).
 */
export const TotpCodeDisplay: React.FC<DisplayProps> = React.memo(
  ({ code, secondsRemaining, period, compact, accessible = true }) => {
    const { colors } = useTheme();
    const styles = useStyles();
    const urgent = secondsRemaining < 6;
    const tint = urgent ? colors.warning : colors.accent;
    const reduced = useReducedMotion();
    const progress = Math.min(1, Math.max(0, secondsRemaining / period));

    // Cross-fade when the code rolls over to the next one (native driver).
    const codeOpacity = useRef(new Animated.Value(1)).current;
    const lastCode = useRef(code);
    useEffect(() => {
      if (lastCode.current === code) return;
      lastCode.current = code;
      if (reduced) return;
      codeOpacity.setValue(0.25);
      const anim = Animated.timing(codeOpacity, {
        toValue: 1,
        duration: dur(motion.duration.medium, reduced),
        easing: motion.easing.standard,
        useNativeDriver: true,
      });
      anim.start();
      return () => anim.stop();
    }, [code, reduced, codeOpacity]);

    return (
      <View
        style={styles.row}
        accessible={accessible}
        importantForAccessibility={accessible ? 'yes' : 'no-hide-descendants'}
        accessibilityLabel={accessible ? `2FA code ${totpSpokenLabel(code, secondsRemaining)}` : undefined}
      >
        <Animated.Text
          style={[styles.code, compact && styles.codeCompact, { opacity: codeOpacity }]}
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
        >
          {formatTotpCode(code)}
        </Animated.Text>
        <View style={styles.ring}>
          <Svg width={RING} height={RING} style={styles.svg}>
            <Circle
              cx={RING / 2}
              cy={RING / 2}
              r={RADIUS}
              stroke={colors.surfaceRaised}
              strokeWidth={STROKE}
              fill="none"
            />
            <Circle
              cx={RING / 2}
              cy={RING / 2}
              r={RADIUS}
              stroke={tint}
              strokeWidth={STROKE}
              strokeLinecap="round"
              fill="none"
              strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
              strokeDashoffset={CIRCUMFERENCE * (1 - progress)}
            />
          </Svg>
          <Text style={[styles.seconds, { color: tint }]} maxFontSizeMultiplier={1.2}>
            {secondsRemaining}
          </Text>
        </View>
      </View>
    );
  },
);
TotpCodeDisplay.displayName = 'TotpCodeDisplay';

type Props = {
  params: TotpParams;
  /** Smaller code, for inline previews (editor). */
  compact?: boolean;
};

/** Live TOTP code with its countdown; ticks itself (see `useTotp`). */
const TotpCodeView: React.FC<Props> = ({ params, compact }) => {
  const state = useTotp(params);
  return <TotpCodeDisplay {...state} compact={compact} />;
};

export default React.memo(TotpCodeView);

const useStyles = makeStyles(({ textStyles }) => ({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  code: {
    ...textStyles.largeTitle,
    fontFamily: monoFont,
    fontWeight: '700',
    letterSpacing: 2,
    flexShrink: 1,
  },
  codeCompact: { ...textStyles.title, fontFamily: monoFont, fontWeight: '700', letterSpacing: 2 },
  ring: { width: RING, height: RING, alignItems: 'center', justifyContent: 'center' },
  // Start the arc at 12 o'clock.
  svg: { position: 'absolute', transform: [{ rotate: '-90deg' }] },
  seconds: { ...textStyles.caption, fontWeight: '700' },
}));
