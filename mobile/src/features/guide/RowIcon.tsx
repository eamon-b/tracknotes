/**
 * The round marker a list row leads with: the map's own glyph for the place in
 * its family's colour, so a row and its pin are recognisably the same thing.
 * The glyphs are the map's bundled images, tinted. An OpenStreetMap place gets
 * a smaller, thinner ring, as its map marker does.
 */

import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useTheme } from '../../theme';
import { radii } from '../../tokens';
import { WAYPOINT_ICON_IMAGES } from '../map/waypoint-icon-images';
import { poiIconName, waypointIconName } from '../map/waypoint-icons';
import { poiColor, waypointColor } from '../elevation/waypoint-category';

/** The column every row's icon sits in, so names line up down the list. */
export const ROW_ICON_SIZE = 34;

export function RowIcon({
  kind,
  type,
}: {
  kind: 'waypoint' | 'poi';
  /** The waypoint's type, or the POI's category. */
  type: string;
}) {
  const { colors } = useTheme();
  const isPoi = kind === 'poi';
  const color = isPoi ? poiColor(type, colors) : waypointColor(type, colors);
  return (
    <View style={styles.column}>
      <View
        style={[
          isPoi ? styles.poiBadge : styles.badge,
          { borderColor: color, backgroundColor: colors.surfaceElevated },
        ]}
      >
        <Image
          source={WAYPOINT_ICON_IMAGES[isPoi ? poiIconName(type) : waypointIconName(type)]}
          style={[isPoi ? styles.poiGlyph : styles.glyph, { tintColor: color }]}
          accessibilityIgnoresInvertColors
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  column: { width: ROW_ICON_SIZE, alignItems: 'center' },
  badge: {
    width: ROW_ICON_SIZE,
    height: ROW_ICON_SIZE,
    borderRadius: radii.full,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  poiBadge: {
    width: 26,
    height: 26,
    borderRadius: radii.full,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyph: { width: 20, height: 20 },
  poiGlyph: { width: 15, height: 15 },
});
