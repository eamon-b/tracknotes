/**
 * Full-height elevation pane for the guide shell.
 *
 * Owns the visible km window and elevation window (the profile is
 * controlled), surfaces the scrub readout in a fixed chip (with how far, and how
 * much climb and descent, it is from the hiker when their position is on the
 * route), offers buttons to
 * stretch or flatten the elevation axis, and shows a reset-zoom affordance
 * whenever the user has zoomed either axis. Fed from `useGuide()` and the plan.
 *
 * It plots the route *as planned* (`use-plan-route`, as the web plan page
 * plots it): the guide trail itself, unless the plan takes an alternate — then
 * the main route with that alternate spliced in, every km a route km, so the
 * profile climbs what the hiker will climb, the alternate's places are its
 * markers, and the stretch it bypasses is not drawn. The position line is the
 * fix placed on that route (`guideKmOnRoute`), and the map's and list's focus
 * windows, which are main-route km, are carried across (`plan-overlay`).
 *
 * The elevation axis is the hiker's, not fitted to the stretch on screen: it
 * opens on 0 m to just above the trail's high point and keeps that while the
 * km window pans and zooms, so a gentle rise still looks gentle. A vertical
 * pinch or the buttons change it.
 *
 * That km window doubles as this pane's focus window (see guide-focus): arriving
 * from the map zooms the profile to the section that was on screen, and leaving
 * hands the same range to whichever pane comes next.
 *
 * OSM points of interest ride along as extra markers on the same `waypoints`
 * prop, tagged `kind: 'poi'` so the profile draws them hollow and the tap lands
 * on their own detail screen. They are appended only once the window is narrow
 * enough for the rings to be readable (see POI_PROFILE_MAX_WINDOW_KM).
 *
 * Waypoints the hiker has ticked as resupply stops are marked in the planned
 * colour at the favourite size, at every zoom (nothing thins waypoint markers).
 *
 * The hiker's plan rides along too, as `stopKms`: one tick per day boundary, in
 * the active km space (`features/plan/plan-overlay`). Unlike the POI ticks they
 * are drawn at every zoom — there are at most a few dozen of them, and where
 * tomorrow ends is exactly the thing a whole-trail view is being consulted for.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useRouter } from 'expo-router';
import { formatDistance, formatElevation } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import { useSettingsStore } from '../../state/settings-store';
import { useFavoritesStore } from '../../state/favorites-store';
import { usePlannedResupplyIds } from '../plan/use-planned-resupply';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import { useGuide } from '../guide/GuideContext';
import { useGuidePaneFocus } from '../guide/GuideFocusContext';
import { useGuidePositionContext } from '../guide/GuidePositionContext';
import { focusAroundKm, isSameFocus } from '../guide/guide-focus';
import { createPlaceView } from '../guide/place-view';
import { orderedWaypoints } from '../guide/guide-trail';
import { useVisiblePois } from '../guide/use-visible-pois';
import { planDirectionOf } from '../plan/plan-stops';
import {
  mainRangesToRoute,
  mainWindowToRoute,
  plannedStopKms,
  routeWindowToMain,
} from '../plan/plan-overlay';
import { guideKmOnRoute, mainActiveKmToRoute, usePlanRoute } from '../plan/use-plan-route';
import { toActiveKm } from '@lib/plan-direction';
import { routeBreakStarts } from '@lib/route-breaks';
import { calculateElevationBetween } from '@lib/track-geometry';
import { readOffTrackSections } from '@lib/off-track';
import { useRoutesStore } from '../routes/routes-store';
import { routeHighlightRanges, type RouteTrackPoint } from '../routes/route-geometry';
import { ElevationProfile, type ProfileReadout, type ProfileWaypoint } from './ElevationProfile';
import {
  clampWindow,
  defaultEleWindow,
  eleBounds,
  mirrorWindow,
  pointAtKmOrEnd,
  scaleEleWindow,
  type EleWindow,
  type KmWindow,
  type ProfileMarkerKind,
} from './geometry';
import type { ProfilePoint } from './lod';
import { poiProfileMarkers, POI_PROFILE_MAX_WINDOW_KM } from './poi-profile';

const ZOOM_EPSILON_KM = 0.01;
const ZOOM_EPSILON_M = 0.5;
/** How much one tap of a vertical-scale button stretches or flattens the relief. */
const ELE_SCALE_STEP = 1.5;

export function ElevationPane() {
  const { colors } = useTheme();
  const { baseTrail, trailId, direction } = useGuide();
  const planDirection = planDirectionOf(direction);
  // The route as planned: the guide trail itself unless the plan takes an
  // alternate, then the main route with it spliced in, in route km.
  const plan = usePlansStore(selectPlan(trailId));
  const { route, trail } = usePlanRoute(plan);
  const { currentKm: guideKm, offTrailMeters, position } = useGuidePositionContext();
  const currentKm = useMemo(
    () =>
      guideKmOnRoute({ currentKm: guideKm, offTrailMeters, position }, route, trail, planDirection),
    [guideKm, offTrailMeters, position, route, trail, planDirection],
  );
  const units = useSettingsStore((s) => s.units);
  const favoriteIds = useFavoritesStore((s) => s.byTrail[trailId]);
  const favoriteSet = useMemo(() => new Set(favoriteIds ?? []), [favoriteIds]);
  // Null until a resupply plan exists; nothing is marked planned before then.
  const plannedIds = usePlannedResupplyIds(trailId, trail);
  const pois = useVisiblePois(trail);
  const router = useRouter();

  const totalKm = trail.track.totalDistance || 0;
  const points = trail.track.displayPoints as ProfilePoint[];

  const waypoints = useMemo<ProfileWaypoint[]>(
    () =>
      orderedWaypoints(trail).map((wp, i) => ({
        id: wp.id ?? `${wp.name}-${i}`,
        type: wp.type,
        totalDistance: wp.totalDistance,
        elevation: wp.elevation,
      })),
    [trail],
  );

  // POI ticks: elevation sampled off the track once per (visible POIs, track),
  // not per frame — the sampling is a binary search per POI.
  const poiMarkers = useMemo(() => poiProfileMarkers(pois, points), [pois, points]);

  // The plan's day boundaries as ticks. Stops are stored NOBO-absolute (main
  // km, or an alternate's own) and this trail is the route as planned,
  // direction-applied, so the conversion goes through the same `plan-overlay`
  // module the map's stop rings use: a stop on a taken alternate is ticked at
  // its true place along it.
  const stopKms = useMemo(
    () => plannedStopKms(plan, planDirection, totalKm, route),
    [plan, planDirection, totalKm, route],
  );

  // Active custom route → shade its on-trail spans on the profile. Saved route
  // km are NOBO-absolute main-route km (route-geometry), so the spans are taken
  // on the main route as stored, carried onto the route as planned (dropping
  // any part a taken alternate bypasses), then direction-applied.
  const activePoints = useRoutesStore((s) => s.activePointsByTrail[trailId]);
  const basePoints = baseTrail.track.displayPoints as RouteTrackPoint[];
  const highlightRanges = useMemo(
    () =>
      activePoints && activePoints.length > 0
        ? mainRangesToRoute(routeHighlightRanges(activePoints, basePoints), route).map((range) => {
            const a = toActiveKm(range.startKm, planDirection, totalKm);
            const b = toActiveKm(range.endKm, planDirection, totalKm);
            return { startKm: Math.min(a, b), endKm: Math.max(a, b) };
          })
        : undefined,
    [activePoints, basePoints, route, planDirection, totalKm],
  );

  // Off-track sections on the route as planned, direction-applied: the
  // splice and the reversal carry them into this trail's km.
  const offTrackRanges = useMemo(
    () => readOffTrackSections(trail.offTrackSections),
    [trail.offTrackSections],
  );

  const [window, setWindow] = useState<KmWindow>({ startKm: 0, endKm: totalKm });
  const [readout, setReadout] = useState<ProfileReadout | null>(null);

  // From the hiker to the spot they tapped, in the direction they would walk it.
  // Moves with the fix, so the chip counts down as they climb.
  const fromHere = useMemo(() => {
    if (!readout || currentKm == null) return null;
    const { gain, loss } = calculateElevationBetween(
      currentKm,
      readout.km,
      trail.track.points,
      routeBreakStarts(trail.track.breaks, 'points'),
    );
    const ahead = readout.km >= currentKm;
    return {
      km: Math.abs(readout.km - currentKm),
      ahead,
      ascentM: ahead ? gain : loss,
      descentM: ahead ? loss : gain,
    };
  }, [readout, currentKm, trail]);

  // Elevation axis: bounds come from the whole track, so they — and the
  // default window — move only when the track does.
  const bounds = useMemo(() => eleBounds(points), [points]);
  const [eleWindow, setEleWindow] = useState<EleWindow>(() => defaultEleWindow(bounds));
  // A different track (another trail, or new data) refits the elevation axis.
  // A direction flip keeps every elevation, so the hiker's scale survives it.
  const fittedBoundsRef = useRef(bounds);
  useEffect(() => {
    const fitted = fittedBoundsRef.current;
    if (fitted.floorM === bounds.floorM && fitted.ceilingM === bounds.ceilingM) return;
    fittedBoundsRef.current = bounds;
    setEleWindow(defaultEleWindow(bounds));
  }, [bounds]);

  // A different (or newly loaded) trail invalidates the km window — refit it to
  // the full new length rather than leaving the zoom parked off the end. A
  // direction flip keeps the trail but renumbers every km, so the window is
  // mirrored to stay on the same stretch of ground, and the readout (a km from
  // the old numbering) is cleared rather than left naming the mirrored spot. So
  // it is on any other new track, whose ground at that km may have changed.
  const fittedRef = useRef({ totalKm, direction, points });
  useEffect(() => {
    const fitted = fittedRef.current;
    if (fitted.totalKm === totalKm && fitted.direction === direction && fitted.points === points) {
      return;
    }
    fittedRef.current = { totalKm, direction, points };
    if (fitted.totalKm !== totalKm) {
      setWindow({ startKm: 0, endKm: totalKm });
    } else if (fitted.direction !== direction) {
      setWindow((w) => mirrorWindow(w, totalKm));
    }
    setReadout(null);
  }, [totalKm, direction, points]);

  const isEleZoomed =
    Math.abs(eleWindow.minM - bounds.floorM) > ZOOM_EPSILON_M ||
    Math.abs(eleWindow.maxM - bounds.ceilingM) > ZOOM_EPSILON_M;
  const isZoomed =
    window.startKm > ZOOM_EPSILON_KM || window.endKm < totalKm - ZOOM_EPSILON_KM || isEleZoomed;

  const resetZoom = useCallback(() => {
    setWindow({ startKm: 0, endKm: totalKm });
    setEleWindow(defaultEleWindow(bounds));
  }, [totalKm, bounds]);

  const stretchElevation = useCallback(() => {
    setEleWindow((w) => scaleEleWindow(w, ELE_SCALE_STEP, bounds));
  }, [bounds]);

  const flattenElevation = useCallback(() => {
    setEleWindow((w) => scaleEleWindow(w, 1 / ELE_SCALE_STEP, bounds));
  }, [bounds]);

  // Hollow POI rings only where they can be told apart: on a whole-trail window
  // a few hundred of them bury the trace.
  const showPoiTicks =
    poiMarkers.length > 0 && window.endKm - window.startKm <= POI_PROFILE_MAX_WINDOW_KM;

  const profileWaypoints = useMemo(
    () => (showPoiTicks ? [...waypoints, ...poiMarkers] : waypoints),
    [waypoints, poiMarkers, showPoiTicks],
  );

  const onWaypointTap = useCallback(
    (id: string, kind: ProfileMarkerKind) => {
      if (kind === 'poi') {
        router.push({
          pathname: '/guide/[trailId]/poi/[poiKey]',
          params: { trailId, poiKey: id },
        });
        return;
      }
      router.push({
        pathname: '/guide/[trailId]/waypoint/[waypointId]',
        params: { trailId, waypointId: id },
      });
    },
    [router, trailId],
  );

  // --- Pane focus ----------------------------------------------------------
  // The profile's zoom window is already a focus window, so leaving hands it
  // over as-is; arriving zooms to the incoming section unless the profile is
  // effectively there already (which would fight a zoom the user just made).
  const [placeView] = useState(createPlaceView);
  // `useGuidePaneFocus` re-reads these handlers on every render, so they can
  // close over `window` directly — no ref needed to keep them current.
  // The other panes speak main-route km; this one plots the route as planned,
  // so a window is carried across (the identity when no alternate is taken).
  const applyFocus = (focus: KmWindow): KmWindow => {
    const onRoute = mainWindowToRoute(focus, route, planDirection);
    const next = clampWindow(onRoute.startKm, onRoute.endKm, totalKm);
    if (isSameFocus(window, next)) return window;
    setWindow(next);
    return next;
  };
  useGuidePaneFocus('elevation', {
    capture: () => routeWindowToMain(window, route, planDirection),
    apply: applyFocus,
    holdsPlace: () => placeView.holds(window),
    showKm: (km) => {
      placeView.show();
      placeView.settle(applyFocus(focusAroundKm(km, route.mainTotalDistance || totalKm)));
      // Marked with the crosshair, as if it had been tapped. A place on a
      // stretch the plan bypasses is not on this trace, so nothing is marked.
      // Held to the trail: a last place's km is rounded, so can sit just past it,
      // which is just before its start walking the other way.
      const onTrail = Math.max(0, Math.min(km, route.mainTotalDistance || totalKm));
      const routeKm = mainActiveKmToRoute(route, onTrail, planDirection);
      const point = routeKm == null ? null : pointAtKmOrEnd(points, routeKm);
      setReadout(point ? { km: point.dist, ele: point.ele } : null);
    },
  });

  if (points.length === 0) {
    return (
      <View style={[styles.empty, { backgroundColor: colors.surface }]}>
        <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>Elevation</Text>
        <Text style={[styles.emptyHint, { color: colors.textSecondary }]}>
          This trail has no elevation data.
        </Text>
      </View>
    );
  }

  return (
    <View style={[styles.root, { backgroundColor: colors.background }]}>
      <View style={styles.topBar} pointerEvents="box-none">
        <View
          style={[
            styles.chip,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
        >
          {readout ? (
            <>
              <Text style={[styles.chipText, { color: colors.textPrimary }]}>
                {formatDistance(readout.km, units)} · {formatElevation(readout.ele, units)}
              </Text>
              {fromHere && (
                <Text
                  style={[styles.chipHint, { color: colors.textSecondary }]}
                  accessibilityLabel={
                    `${formatDistance(fromHere.km, units)} ${fromHere.ahead ? 'ahead of' : 'behind'} you, ` +
                    `${formatElevation(fromHere.ascentM, units)} up, ` +
                    `${formatElevation(fromHere.descentM, units)} down`
                  }
                >
                  {`${formatDistance(fromHere.km, units)} ${fromHere.ahead ? 'ahead' : 'back'} · ` +
                    `↑ ${formatElevation(fromHere.ascentM, units)} ` +
                    `↓ ${formatElevation(fromHere.descentM, units)}`}
                </Text>
              )}
            </>
          ) : (
            <Text style={[styles.chipHint, { color: colors.textSecondary }]}>
              Tap to read off · pinch to zoom (up/down for height) · drag to pan
            </Text>
          )}
        </View>

        <View style={styles.scaleButtons}>
          <Pressable
            onPress={stretchElevation}
            accessibilityRole="button"
            accessibilityLabel="Stretch elevation"
            style={({ pressed }) => [
              styles.iconButton,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <MaterialCommunityIcons
              name="arrow-expand-vertical"
              size={glyphSizes.sm}
              color={colors.accent}
            />
          </Pressable>
          <Pressable
            onPress={flattenElevation}
            accessibilityRole="button"
            accessibilityLabel="Flatten elevation"
            style={({ pressed }) => [
              styles.iconButton,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <MaterialCommunityIcons
              name="arrow-collapse-vertical"
              size={glyphSizes.sm}
              color={colors.accent}
            />
          </Pressable>
        </View>

        {isZoomed && (
          <Pressable
            onPress={resetZoom}
            accessibilityRole="button"
            accessibilityLabel="Reset zoom"
            style={({ pressed }) => [
              styles.resetButton,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.resetText, { color: colors.accent }]}>Reset zoom</Text>
          </Pressable>
        )}
      </View>

      <View style={styles.profile}>
        <ElevationProfile
          points={points}
          totalKm={totalKm}
          waypoints={profileWaypoints}
          favoriteIds={favoriteSet}
          plannedIds={plannedIds ?? undefined}
          unit={units}
          currentKm={currentKm}
          window={window}
          onWindowChange={setWindow}
          eleWindow={eleWindow}
          eleBounds={bounds}
          onEleWindowChange={setEleWindow}
          highlightRanges={highlightRanges}
          offTrackRanges={offTrackRanges}
          stopKms={stopKms}
          onWaypointTap={onWaypointTap}
          readout={readout}
          onScrub={setReadout}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xs,
  },
  chip: {
    flexShrink: 1,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: {
    ...typography.dataSmall,
    fontVariant: ['tabular-nums'],
  },
  chipHint: {
    ...typography.caption,
  },
  scaleButtons: {
    flexDirection: 'row',
    gap: spacing.xs,
    marginLeft: 'auto',
  },
  iconButton: {
    width: touchTarget.min,
    height: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  resetButton: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  resetText: {
    ...typography.titleSmall,
  },
  pressed: {
    opacity: 0.6,
  },
  profile: {
    flex: 1,
    paddingHorizontal: spacing.sm,
    paddingBottom: spacing.md,
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    padding: spacing.xl,
  },
  emptyTitle: {
    ...typography.displaySmall,
  },
  emptyHint: {
    ...typography.bodySmall,
    textAlign: 'center',
  },
});
