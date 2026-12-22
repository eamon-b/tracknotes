/**
 * Today — the day of the plan dated today, waypoint by waypoint.
 *
 * From the stop the hiker slept at to the one entered for tonight, every
 * waypoint between with how far it is from the row before, and the climb and
 * descent on the way, and among them the OpenStreetMap points of interest the
 * guide's POI filter shows (restaurants, konbini, shops, water taps, …), each
 * with its km from the start and how far off the trail it is. Chips under the
 * day's summary edit that filter — the same one the map's layers sheet edits.
 * The header button that opens it shows only when today
 * has a planned day (`TodayHeaderButton`); opened any other way, the screen
 * says why there is nothing to show. On a rest day it says where.
 *
 * With location on, a line says how far is left to tonight's stop (or how far
 * the hiker is before the day's start or past its end), and a divider sits
 * among the rows where they are.
 *
 * Read-only: stops are made and changed on the Plan screen, the map and the
 * waypoint screen. The list itself is `DayWaypointList`, which the Day screen
 * (any day tapped on the Plan screen) shares. "For your watch" opens the watch
 * export on today's day.
 */

import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useTheme } from '../../../src/theme';
import { radii, spacing, touchTarget, typography } from '../../../src/tokens';
import { emptyMessage, hereText, withHere } from '../../../src/features/plan/today-plan';
import { formatPlanDate } from '../../../src/features/plan/plan-format';
import { StopDetails } from '../../../src/features/plan/StopDetails';
import { useHereToday } from '../../../src/features/plan/use-here-today';
import { useSettingsStore } from '../../../src/state/settings-store';
import { useTodayPlan } from '../../../src/features/plan/use-today-plan';
import { DayWaypointList } from '../../../src/features/plan/DayWaypointList';
import { watchExportRouteParams } from '../../../src/features/watch-export/watch-export-model';

export default function TodayScreen() {
  const { trailId } = useLocalSearchParams<{ trailId: string }>();
  const router = useRouter();
  const { colors } = useTheme();
  const { today, stop, entries, pois, date, hasStartDate, hasStops } = useTodayPlan();
  const here = useHereToday(today?.kind === 'walk' ? today.day : null);
  const shownEntries = useMemo(() => withHere(entries, here), [entries, here]);
  const units = useSettingsStore((s) => s.units);

  const openPlanner = () => router.push({ pathname: '/guide/[trailId]/plan', params: { trailId } });

  if (!today || today.kind !== 'walk') {
    return (
      <View style={[styles.empty, { backgroundColor: colors.background }]}>
        <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
          {today ? 'Rest day' : 'Nothing planned for today'}
        </Text>
        <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
          {emptyMessage(today, date, hasStops, hasStartDate)}
        </Text>
        <StopDetails stop={stop} />
        <Pressable
          onPress={openPlanner}
          accessibilityRole="button"
          accessibilityLabel="Open planner"
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.buttonText, { color: colors.accentText }]}>Open planner</Text>
        </Pressable>
      </View>
    );
  }

  const { day } = today;
  return (
    <DayWaypointList
      trailId={trailId}
      day={day}
      lead={`Day ${day.dayNumber} · ${formatPlanDate(date)}`}
      endLead="Tonight"
      entries={shownEntries}
      endStop={stop}
      here={here ? hereText(here, day, units) : undefined}
      pois={pois}
      onForWatch={() =>
        router.push({
          pathname: '/guide/[trailId]/watch-export',
          params: { trailId, ...watchExportRouteParams(undefined, day) },
        })
      }
    />
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, padding: spacing.xl, gap: spacing.md, justifyContent: 'center' },
  emptyTitle: { ...typography.titleLarge },
  emptyBody: { ...typography.body },
  button: {
    minHeight: touchTarget.min,
    borderRadius: radii.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
