/**
 * Water carries — the longest stretches with no water recorded, from the shared
 * `analyzeWaterCarryForSection` (top ~5, biggest first). One that passes
 * sources recorded as seasonal or unreliable is measured past them, with the
 * carry to each of them listed under it. Stretches at/over the hiker's
 * dry-stretch threshold (`isDryStretch`) are flagged.
 * Safety-critical for Australian trails, so the flag is loud.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { formatDistance } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import type { Units } from '../../state/settings-store';
import { WATER_CARRY_CAVEAT } from '@lib/recorded-water';
import {
  gapEndNote,
  gapStartNote,
  passesUnreliableWater,
  UNRELIABLE_BETWEEN,
} from '@lib/water-carry-calculator';
import { dryStretchBadge } from './plan-format';
import type { WaterGap, WaterStretch } from '@lib/plan-types';

export function WaterCarryCard({
  carries,
  hasData,
  dryStretchKm,
  units,
}: {
  carries: WaterStretch[];
  hasData: boolean;
  /** The threshold the carries were flagged against, named in the badge. */
  dryStretchKm: number;
  units: Units;
}) {
  const { colors } = useTheme();

  if (!hasData || carries.length === 0) {
    return (
      <Text style={[styles.empty, { color: colors.textSecondary }]}>
        No water recorded in this section.
      </Text>
    );
  }

  return (
    <View style={styles.list}>
      <Text style={[styles.stats, { color: colors.textSecondary }]}>{WATER_CARRY_CAVEAT}</Text>
      {carries.map((stretch, i) => {
        const between = passesUnreliableWater(stretch);
        const startNote = gapStartNote(stretch.gaps[0]);
        return (
          <View
            key={`${stretch.fromKm}-${stretch.toKm}-${i}`}
            style={[
              styles.card,
              {
                backgroundColor: colors.surface,
                borderColor: stretch.isDryStretch ? colors.danger : colors.border,
              },
            ]}
          >
            <Text style={[styles.route, { color: colors.textPrimary }]} numberOfLines={2}>
              {stretch.fromName} → {stretch.toName}
            </Text>
            {stretch.isDryStretch && (
              <View style={[styles.badge, { backgroundColor: colors.danger }]}>
                <Text style={[styles.badgeText, { color: colors.dangerText }]}>
                  {dryStretchBadge(dryStretchKm, units, between)}
                </Text>
              </View>
            )}
            <Text style={[styles.stats, { color: colors.textSecondary }]}>
              {formatDistance(stretch.distanceKm, units)}{' '}
              {between ? UNRELIABLE_BETWEEN : `carry${offRouteText(stretch.gaps[0], units)}`}
            </Text>
            {startNote && (
              <Text style={[styles.stats, { color: colors.textSecondary }]}>{startNote}</Text>
            )}
            {stretch.gaps.map((gap) => {
              const note = gapEndNote(gap);
              return (
                <React.Fragment key={gap.toKm}>
                  {between && (
                    <Text style={[styles.stats, { color: colors.textPrimary }]}>
                      {gap.fromName} → {gap.toName}: {formatDistance(gap.distanceKm, units)}
                      {offRouteText(gap, units)}
                    </Text>
                  )}
                  {note && (
                    <Text style={[styles.stats, { color: colors.textSecondary }]}>{note}</Text>
                  )}
                </React.Fragment>
              );
            })}
          </View>
        );
      })}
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
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  route: { ...typography.titleSmall },
  badge: {
    alignSelf: 'flex-start',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
  },
  badgeText: { ...typography.caption, fontWeight: '700' },
  stats: { ...typography.bodySmall, fontVariant: ['tabular-nums'] },
});
