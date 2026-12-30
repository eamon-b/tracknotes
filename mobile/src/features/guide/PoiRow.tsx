/**
 * One OpenStreetMap point of interest in the datasheet.
 *
 * Deliberately close to a waypoint row in layout — same icon column, same
 * signed distance-from-me — and deliberately unmistakable in content: an "OSM"
 * pill sits where the waypoint type goes, the icon is the map's smaller POI
 * marker, and the line under the name says how far off the trail the place is
 * instead of its elevation. A POI is a lead the walker checks, not a waypoint the
 * trail data stands behind, so it carries no favourite heart, no water chip and
 * no comment count.
 *
 * Memoised on finished strings, as `WaypointRow` is.
 */

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { DistanceUnit } from '@lib/format-distance';
import { poiCategoryLabel, poiDisplayName } from '@lib/poi-display';
import type { TrailPOI } from '@lib/trail-types';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import { OffTrailBadge, offTrailA11y } from './OffTrailBadge';
import { RowIcon } from './RowIcon';
import { MORE_COLUMN_WIDTH, NAME_MIN_WIDTH } from './WaypointRow';

export const PoiRow = React.memo(function PoiRow({
  poi,
  units,
  distance,
  distanceMuted,
  spokenDistance,
  onOpen,
}: {
  poi: TrailPOI;
  units: DistanceUnit;
  /** From the hiker, from the place measured from, or its km. */
  distance: string;
  /** Behind the hiker (or before the place measured from): drawn quieter. */
  distanceMuted: boolean;
  /** `distance` as said aloud. */
  spokenDistance: string;
  onOpen: (poi: TrailPOI) => void;
}) {
  const { colors } = useTheme();
  const name = poiDisplayName(poi);

  return (
    <Pressable
      onPress={() => onOpen(poi)}
      accessibilityRole="button"
      // The label replaces the row's own text for a screen reader, so it says it all.
      accessibilityLabel={`Open ${name} (OpenStreetMap), ${poiCategoryLabel(poi.category)}, ${spokenDistance}${offTrailA11y(poi.distanceFromTrail * 1000, units)}`}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <View style={styles.row}>
        <RowIcon kind="poi" type={poi.category} />
        <View style={styles.main}>
          <View style={styles.nameRow}>
            <Text style={[styles.name, { color: colors.textPrimary }]} numberOfLines={2}>
              {name}
            </Text>
            <Text
              style={[
                styles.distance,
                { color: distanceMuted ? colors.textSecondary : colors.textPrimary },
              ]}
            >
              {distance}
            </Text>
          </View>
          <View style={styles.facts}>
            <View style={[styles.osmPill, { borderColor: colors.textSecondary }]}>
              <Text style={[styles.osmPillText, { color: colors.textSecondary }]}>OSM</Text>
            </View>
            <Text style={[styles.type, { color: colors.textSecondary }]}>
              {poiCategoryLabel(poi.category)}
            </Text>
            {/* Only drawn when the place is a walk from the trail: a POI a few
                metres off it is on the trail as far as the hiker cares. */}
            <OffTrailBadge metres={poi.distanceFromTrail * 1000} units={units} />
          </View>
        </View>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    // No chevron, but its distances line up with the rows that have one.
    paddingRight: MORE_COLUMN_WIDTH,
    gap: spacing.md,
    borderRadius: radii.sm,
  },
  main: {
    flex: 1,
    gap: spacing.xs,
  },
  nameRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: spacing.sm,
  },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.sm,
    rowGap: spacing.xs,
  },
  osmPill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.full,
    paddingHorizontal: spacing.sm,
  },
  osmPillText: {
    ...typography.caption,
    fontWeight: '600',
  },
  type: {
    ...typography.caption,
  },
  name: {
    ...typography.body,
    // Room for a word or two; a longer distance wraps below instead of taking it.
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: NAME_MIN_WIDTH,
  },
  distance: {
    ...typography.dataSmall,
    flexShrink: 0,
  },
  pressed: {
    opacity: 0.6,
  },
});
