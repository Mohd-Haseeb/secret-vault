import { GlassView, isGlassEffectAPIAvailable } from 'expo-glass-effect';
import React from 'react';
import { StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import { makeStyles, useTheme } from '../theming';

type Props = {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  tintColor?: string;
  interactive?: boolean;
  /** Opaque fallback, for surfaces that float over content (toasts). */
  solid?: boolean;
};

// Resolved once: the native iOS 26 Liquid Glass API either exists or it doesn't.
const hasLiquidGlass = isGlassEffectAPIAvailable();

/**
 * iOS 26 Liquid Glass surface. Falls back to a translucent, hairline-bordered
 * view on older iOS, Android and web.
 */
const GlassSurface: React.FC<Props> = ({
  children,
  style,
  tintColor,
  interactive = false,
  solid = false,
}) => {
  const { dark } = useTheme();
  const styles = useStyles();
  if (hasLiquidGlass) {
    return (
      <GlassView
        glassEffectStyle="regular"
        colorScheme={dark ? 'dark' : 'light'}
        tintColor={tintColor}
        isInteractive={interactive}
        style={[styles.glass, style]}
      >
        {children}
      </GlassView>
    );
  }

  return <View style={[styles.fallback, solid && styles.solid, style]}>{children}</View>;
};

export default React.memo(GlassSurface);

const useStyles = makeStyles(({ colors, dark }) => ({
  glass: {
    overflow: 'hidden',
  },
  fallback: {
    backgroundColor: colors.glass,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.glassBorder,
    overflow: 'hidden',
  },
  solid: {
    backgroundColor: colors.surfaceRaised,
    // Floating over content: on the light theme the raised grey is nearly the page colour,
    // so lift it with a soft shadow (dark keeps its flat look).
    // (overflow must be visible or iOS clips the shadow; the solid fill needs no clipping.)
    ...(dark ? null : { overflow: 'visible' as const, elevation: 4, shadowColor: '#0e1a2b', shadowOpacity: 0.16, shadowRadius: 10, shadowOffset: { width: 0, height: 3 } }),
  },
}));
