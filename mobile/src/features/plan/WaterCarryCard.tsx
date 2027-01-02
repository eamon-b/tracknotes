/**
 * Water carries, from the shared `analyzeWaterCarryForSection`, said in the
 * shared words of `@lib/water-carry-text`: the longest between places with
 * water recorded and the longest if the doubtful ones are empty, at the same
 * size; the five longest carries; and the doubtful places with their records
 * quoted, folded until asked for (the AAWT has dozens).
 *
 * The red mark is for a carry that reaches the hiker's threshold between any
 * two places. One that reaches it only if a doubtful place is empty has its
 * own mark, in other words and another colour.
 */

import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { formatDistance } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import type { Units } from '../../state/settings-store';
import { DOUBT_LABEL, WATER_CARRY_CAVEAT } from '@lib/recorded-water';
import type { WaterCarryAnalysis } from '@lib/water-carry-calculator';
import {
  allDoubtfulText,
  doubtfulSourceText,
  undrinkableText,
  unlistedGapTexts,
  waterGapMark,
  waterHeadlines,
  waterSpanText,
} from '@lib/water-carry-text';
import { formatDryStretch } from './plan-format';
import type { WaterGap } from '@lib/plan-types';

export function WaterCarryCard({
  water,
  carries,
  dryStretchKm,
  units,
}: {
  water: WaterCarryAnalysis;
  /** The longest of `water.gaps`, biggest first. */
  carries: WaterGap[];
  /** The threshold the carries were flagged against, named in the marks. */
  dryStretchKm: number;
  units: Units;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const small = [styles.stats, { color: colors.textSecondary }];
  const undrinkable = water.undrinkable.map((point) => (
    <Text key={`${point.name}-${point.km}`} style={small}>
      {undrinkableText(point, units)}
    </Text>
  ));

  if (!water.hasWaterData || carries.length === 0) {
    return (
      <View style={styles.list}>
        <Text style={[styles.empty, { color: colors.textSecondary }]}>
          No water recorded in this section.
        </Text>
        {undrinkable}
      </View>
    );
  }

  const { doubtful } = water;
  const threshold = formatDryStretch(dryStretchKm, units);
  const allDoubtful = allDoubtfulText(water);
  const unlisted = water.gaps.filter((gap) => !carries.includes(gap));
  const count = doubtful.length === 1 ? '1 place' : `${doubtful.length} places`;
  return (
    <View style={styles.list}>
      {waterHeadlines(water, units).map(({ label, distance, where }) => (
        <Text key={label} style={[styles.headline, { color: colors.textPrimary }]}>
          {label}: <Text style={styles.figure}>{distance}</Text>, {where}
        </Text>
      ))}
      {allDoubtful && <Text style={small}>{allDoubtful}</Text>}
      <Text style={small}>{WATER_CARRY_CAVEAT}</Text>
      {carries.map((gap) => {
        const mark = waterGapMark(gap, threshold);
        const red = mark?.kind === 'recorded';
        return (
          <View
            key={gap.toKm}
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: red ? colors.danger : colors.border,
              },
            ]}
          >
            <Text style={[styles.route, { color: colors.textPrimary }]}>
              {waterSpanText(gap, units)}
            </Text>
            <Text style={small}>
              {formatDistance(gap.distanceKm, units)}
              {offRouteText(gap, units)}
            </Text>
            {mark && (
              <View
                style={[
                  styles.badge,
                  red
                    ? { backgroundColor: colors.danger, borderColor: colors.danger }
                    : { borderColor: colors.textSecondary },
                ]}
              >
                <Text
                  style={[
                    styles.badgeText,
                    { color: red ? colors.dangerText : colors.textPrimary },
                  ]}
                >
                  {mark.text}
                </Text>
              </View>
            )}
            {gap.toNote && !gap.toDoubtful && (
              <Text style={small}>
                {gap.toName}: {gap.toNote}
              </Text>
            )}
          </View>
        );
      })}
      {unlistedGapTexts(unlisted, threshold).map((line) => (
        <Text key={line} style={small}>
          {line}.
        </Text>
      ))}
      {doubtful.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          style={styles.toggle}
        >
          <Text style={[styles.headline, { color: colors.textPrimary }]}>
            {open ? '▾ Hide' : '▸ Show'} the {count} recorded as {DOUBT_LABEL}
          </Text>
        </Pressable>
      )}
      {open &&
        doubtful.map((source) => (
          <Text key={`${source.name}-${source.km}`} style={small}>
            {doubtfulSourceText(source, units)}
          </Text>
        ))}
      {undrinkable}
    </View>
  );
}

/** " (incl. 2.3 km off route to water)" — the walk to and from sources off the route. */
function offRouteText(gap: WaterGap, units: Parameters<typeof formatDistance>[1]): string {
  const km = (gap.fromOffTrailKm ?? 0) + (gap.toOffTrailKm ?? 0);
  return km > 0 ? ` (incl. ${formatDistance(km, units)} off route to water)` : '';
}

const styles = StyleSheet.create({
  list: { gap: spacing.md },
  empty: { ...typography.bodySmall, paddingVertical: spacing.md },
  headline: { ...typography.bodySmall, fontVariant: ['tabular-nums'] },
  figure: { fontWeight: '700' },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  route: { ...typography.titleSmall },
  // Full width, never sized to its text: Android can measure text a hair narrow and drop the last word.
  badge: {
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.md,
  },
  badgeText: { ...typography.caption, fontWeight: '700' },
  stats: { ...typography.bodySmall, fontVariant: ['tabular-nums'] },
  toggle: { minHeight: 44, justifyContent: 'center' },
});
