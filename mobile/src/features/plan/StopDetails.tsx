/**
 * What the hiker entered about a night — booked, and the note — where the day
 * that ends there is shown: the day cards, the Day screen and Today. Nothing for
 * a stop with neither. As on the web planner's day cards.
 */

import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { PlanStop } from '@lib/plan-types';
import { useTheme } from '../../theme';
import { spacing, typography } from '../../tokens';

export function StopDetails({
  stop,
  numberOfLines,
}: {
  stop: Pick<PlanStop, 'booked' | 'note'> | undefined;
  /** Lines of the note shown; all of it when absent. */
  numberOfLines?: number;
}) {
  const { colors } = useTheme();
  if (!stop || (!stop.booked && !stop.note)) return null;
  return (
    <View style={styles.root}>
      {stop.booked && <Text style={[styles.booked, { color: colors.success }]}>✓ Booked</Text>}
      {stop.note ? (
        <Text style={[styles.note, { color: colors.textPrimary }]} numberOfLines={numberOfLines}>
          {stop.note}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: spacing.xs },
  booked: { ...typography.caption, fontWeight: '700' },
  note: { ...typography.bodySmall },
});
