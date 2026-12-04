import React from 'react';
import { Text, View } from 'react-native';
import { avatarColor, monogram } from '../theme';
import { makeStyles } from '../theming';

type Props = { label: string; size?: number };

const Monogram: React.FC<Props> = ({ label, size = 44 }) => {
  const styles = useStyles();
  return (
    <View
      style={[
        styles.box,
        { width: size, height: size, borderRadius: size / 3, backgroundColor: avatarColor(label) },
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text style={[styles.letter, { fontSize: size * 0.45 }]} allowFontScaling={false}>
        {monogram(label)}
      </Text>
    </View>
  );
};

export default React.memo(Monogram);

const useStyles = makeStyles(({ colors }) => ({
  box: { alignItems: 'center', justifyContent: 'center' },
  letter: { color: colors.onAvatar, fontWeight: '800' },
}));
