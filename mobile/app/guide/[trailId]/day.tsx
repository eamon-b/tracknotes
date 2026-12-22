/**
 * One day of the plan, waypoint by waypoint — what a day card on the Plan
 * screen opens.
 *
 * The same list as the Today screen (`DayWaypointList`): from the stop slept
 * at to the night's stop, every waypoint between with the distance, climb and
 * descent from the row before, and among them the OpenStreetMap points of
 * interest the guide's POI filter shows. The route params (`dayRouteParams`)
 * carry the day as the card showed it and the Plan screen's section, and the
 * day is rebuilt from the plan over that section (dropped when it no longer
 * fits the route), so an edit made from a waypoint pushed over this screen,
 * or a data reload, shows here. The day is the one that starts where the
 * opened one did (`currentPlanDay`); when the plan is "not planned yet" from
 * there, or no day starts there any more, the screen says so. The rows are
 * measured on the route the plan walks (`use-plan-route`), as the Plan
 * screen's are.
 *
 * Read-only, like Today: stops are made and changed on the Plan screen.
 * "For your watch" opens the watch export on this day.
 */

import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { KM_EPSILON } from '@lib/plan-direction';
import { useTheme } from '../../../src/theme';
import { spacing, typography } from '../../../src/tokens';
import { useGuide } from '../../../src/features/guide/GuideContext';
import { usePlanBasis } from '../../../src/features/plan/use-plan-glance';
import { stopAtActiveKm } from '../../../src/features/plan/plan-stops';
import { planGlance } from '../../../src/features/plan/plan-glance';
import {
  currentPlanDay,
  dayFromRouteParams,
  sectionFromRouteParams,
  sectionOnRoute,
} from '../../../src/features/plan/today-plan';
import { useDayEntries, useLocalDate } from '../../../src/features/plan/use-today-plan';
import { formatPlanDate } from '../../../src/features/plan/plan-format';
import { DayWaypointList } from '../../../src/features/plan/DayWaypointList';
import { watchExportRouteParams } from '../../../src/features/watch-export/watch-export-model';

export default function DayScreen() {
  const params = useLocalSearchParams<Record<string, string>>();
  const { trailId } = useGuide();
  const router = useRouter();
  const { colors } = useTheme();
  const { trail, plan, options } = usePlanBasis();
  const today = useLocalDate();
  // Params are strings re-made on every render; key the parse on their values.
  const paramsKey = JSON.stringify(params);
  const opened = useMemo(
    () => ({ day: dayFromRouteParams(params), section: sectionFromRouteParams(params) }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paramsKey],
  );
  const current = useMemo(() => {
    if (!opened.day) return null;
    const section = sectionOnRoute(opened.section, trail.track.totalDistance);
    return currentPlanDay(planGlance(trail, plan, options, section), opened.day);
  }, [trail, plan, options, opened]);
  const day = current?.kind === 'day' ? current.day : null;
  const { entries, pois } = useDayEntries(trail, day);

  if (!day) {
    const message =
      current === null
        ? 'This day could not be opened. Go back to the planner and tap it again.'
        : current.kind === 'unplanned'
          ? `Not planned yet: from ${current.day.startName} the plan has no stop within a day's walk. Add one in the planner.`
          : 'This day is no longer in the plan. Go back to the planner to see the days as they are now.';
    return (
      <View style={[styles.empty, { backgroundColor: colors.background }]}>
        <Stack.Screen options={{ title: 'Day' }} />
        <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>{message}</Text>
      </View>
    );
  }

  const endLead =
    day.date === today
      ? 'Tonight'
      : day.endKm >= trail.track.totalDistance - KM_EPSILON
        ? 'Finish'
        : 'Overnight';
  return (
    <>
      <Stack.Screen options={{ title: `Day ${day.dayNumber}` }} />
      <DayWaypointList
        trailId={trailId}
        day={day}
        lead={
          day.date !== undefined
            ? `Day ${day.dayNumber} · ${formatPlanDate(day.date)}`
            : `Day ${day.dayNumber}`
        }
        endLead={endLead}
        entries={entries}
        endStop={stopAtActiveKm(plan, day.endKm, options.direction, trail.track.totalDistance)}
        pois={pois}
        onForWatch={() =>
          router.push({
            pathname: '/guide/[trailId]/watch-export',
            params: { trailId, ...watchExportRouteParams(opened.section, day) },
          })
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  empty: { flex: 1, padding: spacing.xl, justifyContent: 'center' },
  emptyBody: { ...typography.body },
});
