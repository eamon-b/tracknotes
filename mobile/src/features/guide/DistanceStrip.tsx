/**
 * Compact one-line "what's next" strip shown above every guide pane.
 *
 * Reads the shared guide position and renders one of four states:
 *   no-permission — a single unobtrusive "Show my location" pill (starts GPS);
 *                   "Location unavailable · Try again" when the last start failed
 *   acquiring     — a quiet "Locating…" hint
 *   fix           — horizontally-scrollable chips: next water / camp / waypoint,
 *                   each with distance and a Naismith ETA (direction-aware),
 *                   plus a "Next resupply" chip once the hiker has made a
 *                   resupply plan
 *   off-trail     — a leading "X m off trail" chip, then the same next chips
 *
 * With a fix, an off-track chip (`OffTrackChip`) names the section of ground
 * with no formed track the hiker is in, or the next one ahead.
 *
 * While GPS is on (acquiring, fix, off-trail) a "Turn off location" button sits
 * at the end of the row: tracking is opt-in, so it must be as easy to stop.
 *
 * All distances/ETAs come from the shared `distance-calculator`; the trail is
 * already direction-applied by the guide, so "next" always means ahead.
 *
 * The resupply chip only exists while a plan does, and past the last planned
 * stop it says so rather than offering the next unplanned town — quietly
 * undoing the plan on the one screen that matters on the trail would be worse
 * than an empty answer. It measures to the planned *stop*, not a waypoint, so a
 * town a side trip leads to counts, and it says what lies beyond the turn-off:
 * "12.3 km + 2.0 km off trail", the walk in timed with the trail, or
 * "+ 35.0 km hitch", which is not.
 *
 * It measures along the route *as planned* (`use-plan-route`): when the plan
 * takes an alternate, a town on it is a stop like any other, and the distance
 * to the next stop runs along the alternate rather than the main stretch it
 * bypasses. The fix is placed on that route (`guideKmOnRoute`); a hiker
 * somewhere the plan does not go — on the main route a taken alternate
 * bypasses — is told so rather than measured from a km the plan never passes.
 * Water, camp and the next waypoint stay the guide trail's.
 *
 * The navigation chips follow (`features/navigation/nav-strip`): the next
 * junction, ford or hazard ahead with its bearing, and the daylight left beside
 * the walking time to the next planned stop or camp.
 */

import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { formatDistance } from '@lib/format-distance';
import { estimateHikingTime } from '@lib/day-calculator';
import { nextResupplyStop } from '@lib/resupply-plan';
import { stopAccessText } from '@lib/resupply-display';
import { routeBreakStarts } from '@lib/route-breaks';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, typography } from '../../tokens';
import { useSettingsStore } from '../../state/settings-store';
import {
  calculateDistancesToWaypoints,
  formatEtaMinutes,
  getNextWaypointsByType,
  tripAlongTrail,
  type WaypointDistance,
} from '../../services/distance-calculator';
import { selectPaceBaseKmh, usePlanInputsStore } from '../plan/plan-inputs-store';
import { planDirectionOf } from '../plan/plan-stops';
import { usePlannedResupplyStops } from '../plan/use-planned-resupply';
import { guideKmOnRoute, usePlanRoute } from '../plan/use-plan-route';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import { ShareIconButton } from '../share/ShareIconButton';
import { useCheckInShare } from '../share/use-check-in-share';
import { useGuide } from './GuideContext';
import { orderedWaypoints } from './guide-trail';
import { useGuidePositionContext } from './GuidePositionContext';
import { OffTrackChip } from './OffTrackChip';
import { waterChipNote } from './water-chip';
import { formatShortDistance } from './waypoint-filters';
import { useNavStripChips } from '../navigation/nav-strip';

interface StripChip {
  key: string;
  label: string;
  value: string;
  /** What the record says of the place, under the figure. */
  note?: string;
}

export function DistanceStrip() {
  const { colors } = useTheme();
  const { trailId, trail, direction } = useGuide();
  const baseKmh = usePlanInputsStore(selectPaceBaseKmh(trailId));
  const units = useSettingsStore((s) => s.units);
  const { status, currentKm, offTrailMeters, position, fixTimestamp, error, start, stop } =
    useGuidePositionContext();
  // The route the plan walks: the guide trail itself unless it takes an alternate.
  const plan = usePlansStore(selectPlan(trailId));
  const { route, trail: routeTrail } = usePlanRoute(plan);
  // Null until a resupply plan exists — no chip at all until then.
  const plannedStops = usePlannedResupplyStops(trailId, routeTrail);
  const routeKm = useMemo(
    () =>
      guideKmOnRoute(
        { currentKm, offTrailMeters, position },
        route,
        routeTrail,
        planDirectionOf(direction),
      ),
    [currentKm, offTrailMeters, position, route, routeTrail, direction],
  );
  const shareCheckIn = useCheckInShare();

  const { chips, campMinutes } = useMemo<{ chips: StripChip[]; campMinutes: number | null }>(() => {
    if (currentKm == null) return { chips: [], campMinutes: null };
    const waypoints = orderedWaypoints(trail);
    const trackPoints = trail.track.points;
    const distances = calculateDistancesToWaypoints(
      currentKm,
      waypoints,
      trackPoints,
      baseKmh,
      routeBreakStarts(trail.track.breaks, 'points'),
    );
    const byType = getNextWaypointsByType(currentKm, waypoints, trackPoints, distances, baseKmh);

    const items: StripChip[] = [];
    const push = (key: string, label: string, wd?: WaypointDistance, note = '') => {
      if (!wd) return;
      items.push({
        key,
        label,
        value: `${formatDistance(wd.trailDistanceKm, units)} · ${formatEtaMinutes(wd.etaMinutes)}`,
        note,
      });
    };
    push('water', 'Next water', byType.water, waterChipNote(byType.water?.waypoint, units));
    push('camp', 'Next camp', byType.campsite);
    if (plannedStops) {
      const stop = routeKm == null ? null : nextResupplyStop(plannedStops, routeKm);
      if (routeKm == null) {
        // On a stretch the plan bypasses: no planned stop is "ahead" of it.
        items.push({ key: 'resupply', label: '', value: 'Not on your planned route' });
      } else if (stop) {
        const trip = tripAlongTrail(
          routeKm,
          stop.km,
          routeTrail.track.points,
          baseKmh,
          routeBreakStarts(routeTrail.track.breaks, 'points'),
        );
        const walk = stop.access;
        // The walk in is timed with the trail; a ride is named, never timed.
        const minutes =
          estimateHikingTime(
            trip.distanceKm + (walk?.walkKm ?? 0),
            trip.ascentM + (walk?.walkAscentM ?? 0),
            trip.descentM + (walk?.walkDescentM ?? 0),
            baseKmh,
          ) * 60;
        const beyond = stopAccessText(walk, (km) => formatDistance(km, units));
        items.push({
          key: 'resupply',
          label: 'Next resupply',
          value:
            `${formatDistance(trip.distanceKm, units)}${beyond ? ` ${beyond}` : ''} · ` +
            formatEtaMinutes(minutes),
        });
      } else {
        // Label-less: the sentence is the whole chip.
        items.push({ key: 'resupply', label: '', value: 'No planned resupply ahead' });
      }
    }
    // "Next waypoint" is the closest upcoming point of any type.
    push('next', 'Next waypoint', distances[0]);
    return { chips: items, campMinutes: byType.campsite?.etaMinutes ?? null };
  }, [trail, currentKm, units, baseKmh, plannedStops, routeKm, routeTrail]);

  const navChips = useNavStripChips({
    trail,
    currentKm,
    position,
    units,
    baseKmh,
    routeKm,
    plan,
    route,
    routeTrail,
    direction: planDirectionOf(direction),
    campMinutes,
    fixTimestamp,
  });

  // --- No fix yet: a single "Show my location" pill / locating hint --------
  if (status === 'no-permission') {
    const pillLabel = error ? 'Location unavailable · Try again' : 'Show my location';
    return (
      <View style={styles.host}>
        <Pressable
          onPress={start}
          accessibilityRole="button"
          accessibilityLabel={pillLabel}
          style={({ pressed }) => [
            styles.pill,
            { backgroundColor: colors.accent },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.pillIcon, { color: colors.accentText }]}>◎</Text>
          <Text style={[styles.pillText, { color: colors.accentText }]}>{pillLabel}</Text>
        </Pressable>
      </View>
    );
  }

  const stopButton = (
    <Pressable
      onPress={stop}
      accessibilityRole="button"
      accessibilityLabel="Turn off location"
      hitSlop={8}
      style={({ pressed }) => [styles.stopButton, pressed && styles.pressed]}
    >
      <Text style={[styles.stopText, { color: colors.textSecondary }]}>Turn off</Text>
    </Pressable>
  );

  if (status === 'acquiring') {
    return (
      <View style={styles.fixRow}>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>Locating…</Text>
        {stopButton}
      </View>
    );
  }

  // --- Have a fix: scrollable chips + a pinned share button ----------------
  // The share button lives OUTSIDE the horizontal scroll so it stays reachable
  // no matter how far the chips run. It only renders here (status fix/off-trail),
  // so a usable position is guaranteed when shared.
  const canShare = position != null && currentKm != null;
  return (
    <View style={styles.fixRow}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.host}
        contentContainerStyle={styles.scrollContent}
      >
        {status === 'off-trail' && offTrailMeters != null && (
          <View
            style={[styles.chip, { backgroundColor: colors.warning, borderColor: colors.warning }]}
          >
            <Text style={[styles.chipValue, { color: colors.warningText }]}>
              {`${formatShortDistance(offTrailMeters, units)} off trail`}
            </Text>
          </View>
        )}
        <OffTrackChip sections={trail.offTrackSections} currentKm={currentKm} />
        {[...chips, ...navChips].map(({ note, ...chip }: StripChip) => {
          return (
            <View
              key={chip.key}
              style={[
                styles.chip,
                note ? styles.notedChip : null,
                { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              ]}
            >
              <View style={styles.chipFigure}>
                {chip.label !== '' && (
                  <Text style={[styles.chipLabel, { color: colors.textSecondary }]}>
                    {chip.label}
                  </Text>
                )}
                <Text style={[styles.chipValue, { color: colors.textPrimary }]}>{chip.value}</Text>
              </View>
              {note ? (
                <Text style={[styles.chipNote, { color: colors.textSecondary }]}>{note}</Text>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
      {stopButton}
      {canShare && (
        <View style={styles.shareSlot}>
          <ShareIconButton
            color={colors.accent}
            onPress={() =>
              void shareCheckIn({
                trailName: trail.config.name,
                totalKm: trail.track.totalDistance,
                units,
                gps: {
                  lat: position.lat,
                  lon: position.lon,
                  currentKm,
                  offTrail: status === 'off-trail',
                },
              })
            }
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fixRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  host: {
    flexGrow: 0,
    flexShrink: 1,
  },
  shareSlot: {
    paddingRight: spacing.lg,
    paddingBottom: spacing.sm,
  },
  scrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    alignSelf: 'flex-start',
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
  },
  pillIcon: {
    fontSize: glyphSizes.sm,
  },
  pillText: {
    ...typography.dataSmall,
    fontWeight: '600',
  },
  hint: {
    ...typography.caption,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.sm,
  },
  pressed: {
    opacity: 0.6,
  },
  stopButton: {
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.sm,
  },
  stopText: {
    ...typography.caption,
    textDecorationLine: 'underline',
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  notedChip: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 0,
    borderRadius: radii.md,
  },
  chipFigure: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  // A width of its own, so it wraps: sized to its text, Android can measure it
  // a hair narrow and drop the last word, here "unreliable".
  chipNote: {
    ...typography.caption,
    width: 240,
  },
  chipLabel: {
    ...typography.caption,
  },
  chipValue: {
    ...typography.dataSmall,
    fontVariant: ['tabular-nums'],
  },
});
