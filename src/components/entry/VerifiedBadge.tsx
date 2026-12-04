import Ionicons from '@expo/vector-icons/Ionicons';
import React from 'react';
import { Text, View } from 'react-native';
import { radii } from '../../theme';
import { makeStyles, useTheme } from '../../theming';

/**
 * "Verified" marker for an app whose signing certificate is stored: icon plus text, so it
 * never relies on colour alone. Autofill only fills such an app while it keeps that signature.
 */
const VerifiedBadge: React.FC = () => {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
  <View
    style={styles.badge}
    accessible
    accessibilityLabel="Verified app. Autofill only fills this exact app."
  >
    <Ionicons name="shield-checkmark" size={14} color={colors.success} />
    <Text style={styles.text}>Verified</Text>
  </View>
  );
};

const useStyles = makeStyles(({ colors, textStyles }) => ({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.successBg,
  },
  text: { ...textStyles.caption, color: colors.success },
}));

export default VerifiedBadge;
