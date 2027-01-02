/**
 * One waypoint in the list: what it is, where it is and the walk to it. The
 * name leads; everything else sits on wrapping lines under it, so no number of
 * chips can squeeze a name away.
 *
 * Memoised, and handed finished strings rather than positions: a GPS fix gives
 * every row a new figure to consider, and only those whose words change draw.
 */

import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { formatElevation, type DistanceUnit } from '@lib/format-distance';
import { placeKindLabel, undrinkableNote } from '@lib/recorded-water';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import type { TrailJson } from '../../services/trail-loader';
import { OffTrailBadge } from './OffTrailBadge';
import { RowIcon } from './RowIcon';
import {
  formatWaterStatusChip,
  waterStatusAccessibilityLabel,
  type WaterAggregate,
} from './water-aggregate';
import { waterStatusMeta } from './waypoint-detail';

/** The least a row's name is given before its distance goes to the next line. */
export const NAME_MIN_WIDTH = 120;
/** The chevron's column, which reaches into the list's own padding. */
export const MORE_COLUMN_WIDTH = touchTarget.min - spacing.md;

export interface WaypointRowProps {
  waypoint: TrailJson['waypoints'][number];
  rowKey: string;
  units: DistanceUnit;
  /** The row's main figure: from the hiker, from the place measured from, or its km. */
  distance: string;
  /** Behind the hiker (or before the place measured from): drawn quieter. */
  distanceMuted: boolean;
  /** The walk from the row above, or to or from the place measured from. */
  leg: string | null;
  /** Everything the row shows, for a screen reader. */
  spokenLabel: string;
  /** How far the place is from the trail line; badged when it is a walk off it. */
  offTrailM: number | null | undefined;
  /** The place's height; null where the route has none (`trailHasElevation`). */
  elevation: number | null;
  favorite: boolean;
  /** A ticked resupply stop — only ever true once a plan exists. */
  planned: boolean;
  /** "Reported by Jo · 12 Oct" on another hiker's shared waypoint, else null. */
  reportedBy: string | null;
  /** Aggregated water verdict, for water waypoints with recent reports. */
  water: WaterAggregate | null;
  expanded: boolean;
  onOpen: (key: string) => void;
  onToggle: (key: string) => void;
}

export const WaypointRow = React.memo(function WaypointRow({
  waypoint,
  rowKey,
  units,
  distance,
  distanceMuted,
  leg,
  spokenLabel,
  offTrailM,
  elevation,
  favorite,
  planned,
  reportedBy,
  water,
  expanded,
  onOpen,
  onToggle,
}: WaypointRowProps) {
  const { colors } = useTheme();
  const quiet = { color: colors.textSecondary };
  const undrinkable = undrinkableNote(waypoint) !== null;
  return (
    <View style={styles.row}>
      <Pressable
        onPress={() => onOpen(rowKey)}
        accessibilityRole="button"
        // A pressable's own label replaces its children's, so it says it all.
        accessibilityLabel={spokenLabel}
        style={({ pressed }) => [styles.open, pressed && styles.pressed]}
      >
        <RowIcon kind="waypoint" type={waypoint.type} />
        <View style={styles.main}>
          <View style={styles.nameRow}>
            <Text style={[styles.name, { color: colors.textPrimary }]} numberOfLines={2}>
              {waypoint.name}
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
          {/* On its own full-width line: among the facts it would be sized to its
              text, which Android can measure a hair narrow and drop the last word. */}
          {undrinkable && <Text style={[styles.quiet, quiet]}>{placeKindLabel(waypoint)}</Text>}
          <View style={styles.facts}>
            {!undrinkable && <Text style={[styles.quiet, quiet]}>{placeKindLabel(waypoint)}</Text>}
            {elevation != null && (
              <Text style={[styles.quiet, quiet]}>{formatElevation(elevation, units)}</Text>
            )}
            {favorite && (
              <Text
                accessibilityLabel="Favorite"
                style={[styles.favoriteBadge, { color: colors.waypointFavorite }]}
              >
                ♥
              </Text>
            )}
            {planned && (
              <View style={[styles.pill, { borderColor: colors.resupplyPlanned }]}>
                <Text style={[styles.pillText, { color: colors.resupplyPlanned }]}>Resupply</Text>
              </View>
            )}
            {water && <WaterStatusChip aggregate={water} />}
            <OffTrailBadge metres={offTrailM} units={units} />
          </View>
          {leg && (
            <Text style={[styles.quiet, quiet]} numberOfLines={2}>
              {leg}
            </Text>
          )}
          {reportedBy && (
            <Text style={[styles.quiet, quiet]} numberOfLines={1}>
              {reportedBy}
            </Text>
          )}
        </View>
      </Pressable>
      <Pressable
        onPress={() => onToggle(rowKey)}
        accessibilityRole="button"
        accessibilityLabel={`More about ${waypoint.name}`}
        accessibilityState={{ expanded }}
        style={({ pressed }) => [styles.more, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons
          name={expanded ? 'chevron-up' : 'chevron-down'}
          size={glyphSizes.xl}
          color={colors.textSecondary}
        />
      </Pressable>
    </View>
  );
});

/**
 * The aggregated water verdict as an inline chip — status label plus how stale
 * the winning report is ("Flowing · 3d"). Outlined rather than filled (the same
 * treatment the waypoint detail screen gives a single report's badge) so the
 * status colour reads without competing with the row's name.
 */
function WaterStatusChip({ aggregate }: { aggregate: WaterAggregate }) {
  const { colors } = useTheme();
  const color = colors[waterStatusMeta(aggregate.status).colorToken];
  return (
    <View
      accessible
      accessibilityLabel={waterStatusAccessibilityLabel(aggregate)}
      style={[styles.pill, { borderColor: color }]}
    >
      <Text style={[styles.pillText, { color }]} numberOfLines={1}>
        {formatWaterStatusChip(aggregate)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  open: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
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
  name: {
    ...typography.body,
    fontWeight: '600',
    // Room for a word or two; a longer distance wraps below instead of taking it.
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: NAME_MIN_WIDTH,
  },
  distance: {
    ...typography.dataSmall,
    flexShrink: 0,
  },
  facts: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: spacing.sm,
    rowGap: spacing.xs,
  },
  quiet: {
    ...typography.caption,
    fontVariant: ['tabular-nums'],
  },
  favoriteBadge: {
    fontSize: glyphSizes.xs,
  },
  pill: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.full,
    paddingHorizontal: spacing.sm,
  },
  pillText: {
    ...typography.caption,
    fontWeight: '600',
  },
  more: {
    width: touchTarget.min,
    minHeight: touchTarget.min,
    alignSelf: 'stretch',
    alignItems: 'center',
    justifyContent: 'center',
    // Into the list's own padding, so the chevron sits at the screen's edge.
    marginRight: -spacing.md,
  },
  pressed: {
    opacity: 0.6,
  },
});
