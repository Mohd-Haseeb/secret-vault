import React from 'react';
import { StyleProp, Text, View, ViewStyle } from 'react-native';
import { layout, tile as tileShape } from '../../theme';
import { makeStyles } from '../../theming';

type Props = {
  /** Small uppercase header above the card. */
  title?: string;
  /** Right side of the header row (e.g. a text button). */
  headerAccessory?: React.ReactNode;
  /** Explanatory text under the card. */
  footer?: React.ReactNode;
  children?: React.ReactNode;
  /** @deprecated Groups no longer draw separators; kept for compatibility. */
  separatorInset?: number;
  style?: StyleProp<ViewStyle>;
  /** Card without padding/separators, for custom content. */
  plain?: boolean;
};

/**
 * Grouped rows, Material 3 Expressive style (Android 16): each direct child is
 * its own tile, 2 dp apart; the group has large outer corners and small inner
 * ones. Rows themselves never draw borders or separators.
 */
const OUTER_RADIUS = tileShape.outerRadius;
const INNER_RADIUS = tileShape.innerRadius;

const Section: React.FC<Props> = ({
  title,
  headerAccessory,
  footer,
  children,
  style,
  plain,
}) => {
  const styles = useStyles();
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[styles.section, style]}>
      {title || headerAccessory ? (
        <View style={styles.header}>
          {title ? (
            <Text style={styles.title} accessibilityRole="header">
              {title}
            </Text>
          ) : (
            <View />
          )}
          {headerAccessory}
        </View>
      ) : null}
      {items.length > 0 ? (
        plain ? (
          <View style={[styles.tile, styles.single, styles.plainCard]}>{items}</View>
        ) : (
          <View style={styles.group}>
            {items.map((child, index) => (
              <View
                key={(child as { key?: string }).key ?? index}
                style={[
                  styles.tile,
                  index === 0 && styles.first,
                  index === items.length - 1 && styles.last,
                ]}
              >
                {child}
              </View>
            ))}
          </View>
        )
      ) : null}
      {footer ? (
        typeof footer === 'string' ? (
          <Text style={styles.footer}>{footer}</Text>
        ) : (
          <View style={styles.footerBox}>{footer}</View>
        )
      ) : null}
    </View>
  );
};

export default Section;

const useStyles = makeStyles(({ colors, textStyles }) => ({
  section: { marginBottom: layout.sectionGap },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    marginBottom: 8,
    minHeight: 20,
  },
  title: textStyles.sectionHeader,
  group: { gap: tileShape.gap },
  tile: {
    backgroundColor: colors.surface,
    borderRadius: INNER_RADIUS,
    overflow: 'hidden',
  },
  first: { borderTopLeftRadius: OUTER_RADIUS, borderTopRightRadius: OUTER_RADIUS },
  last: { borderBottomLeftRadius: OUTER_RADIUS, borderBottomRightRadius: OUTER_RADIUS },
  single: { borderRadius: OUTER_RADIUS },
  plainCard: { padding: 16 },
  footer: { ...textStyles.footnote, paddingHorizontal: 4, marginTop: 8 },
  footerBox: { paddingHorizontal: 4, marginTop: 8 },
}));
