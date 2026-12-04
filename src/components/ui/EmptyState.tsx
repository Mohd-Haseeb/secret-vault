import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Text, View } from 'react-native';
import { makeStyles, useTheme } from '../../theming';

type Props = {
  icon: React.ComponentProps<typeof Ionicons>['name'];
  title: string;
  body?: string;
  /** Buttons, stacked. */
  children?: React.ReactNode;
};

/** Centered icon, title, explanation and actions for empty screens and lists. */
const EmptyState: React.FC<Props> = ({ icon, title, body, children }) => {
  const { colors, textStyles } = useTheme();
  const styles = useStyles();
  return (
  <View style={styles.wrap}>
    <View style={styles.iconRing}>
      <Ionicons name={icon} size={34} color={colors.accent} />
    </View>
    <Text style={[textStyles.title, styles.center]} accessibilityRole="header">
      {title}
    </Text>
    {body ? <Text style={[textStyles.subhead, styles.center, styles.body]}>{body}</Text> : null}
    {children ? <View style={styles.actions}>{children}</View> : null}
  </View>
  );
};

export default EmptyState;

const useStyles = makeStyles(({ colors }) => ({
  wrap: { alignItems: 'center', paddingHorizontal: 24, paddingVertical: 40, gap: 10 },
  iconRing: {
    width: 76,
    height: 76,
    borderRadius: 38,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentTint,
    borderWidth: 1,
    borderColor: colors.accentTintBorder,
    marginBottom: 8,
  },
  center: { textAlign: 'center' },
  body: { maxWidth: 340 },
  actions: { alignSelf: 'stretch', gap: 10, marginTop: 14, maxWidth: 360, width: '100%', marginHorizontal: 'auto' },
}));
