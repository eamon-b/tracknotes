/**
 * First-class elevation profile rendered with Skia.
 *
 * Ported from the old app's `ElevationProfile` and extended for the new guide:
 *  - extreme-preserving LOD (precomputed once; selected per zoom — never
 *    resampled per frame), with the raw track drawn verbatim once a zoomed
 *    window is small enough to afford it,
 *  - pinch-to-zoom on either axis (anchored on the pinch focal point; fingers
 *    side by side zoom distance, one above the other zoom elevation, a
 *    diagonal both) plus one-finger pan, committed to the controlled `window`
 *    (km) and `eleWindow` (metres) props,
 *  - a y-axis that never auto-fits the visible stretch: it shows the hiker's
 *    elevation window — by default 0 m to just above the trail's high point —
 *    so relief keeps its true proportions while panning and zooming in km,
 *  - waypoint markers on the trace, plus hollow rings for OSM points of
 *    interest (tap → `onWaypointTap`, which is handed the marker's `kind` so
 *    the parent can route a POI to its own screen),
 *  - day-boundary ticks for the hiker's plan (`stopKms`),
 *  - tap-to-scrub crosshair on the trace, read off between track points
 *    (`pointAtKm`) so it is where the finger was at any zoom,
 *  - a `currentKm` GPS marker: the hiker's position on the trace, when it is in
 *    the visible window,
 *  - for a screen reader, one element that says what the chart shows, with
 *    actions to zoom it and move it along.
 *
 * The component is controlled: the parent owns the visible `window` and
 * `eleWindow`, and the profile reports changes via `onWindowChange` and
 * `onEleWindowChange`. Colors are theme-resolved so
 * the Skia canvas adapts to dark mode.
 *
 * Gesture design: recognition is native (gesture-handler), and the callbacks
 * and the window arithmetic run on JS (`runOnJS: true`), against a snapshot of the
 * window taken at gesture start — so every frame is computed from the *raw*
 * gesture delta. That keeps the handlers referentially stable (a gesture object
 * recreated mid-drag is cancelled by gesture-handler) and makes the committed
 * window exact even when intermediate frames are throttled or suppressed.
 */

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
} from 'react-native';
import {
  Canvas,
  Circle,
  Group,
  LinearGradient,
  Line,
  Path,
  Rect,
  Skia,
  vec,
} from '@shopify/react-native-skia';
import {
  GestureDetector,
  useCompetingGestures,
  usePanGesture,
  usePinchGesture,
  useSimultaneousGestures,
  useTapGesture,
  type PanGestureConfig,
  type PinchGestureConfig,
  type TapGestureConfig,
} from 'react-native-gesture-handler';
import { formatDistance, formatElevation, type DistanceUnit } from '@lib/format-distance';
import { useReduceMotion, useTheme } from '../../theme';
import { spacing, typography } from '../../tokens';
import { distanceAxisTicks, elevationAxis, type AxisTick } from './axis';
import { buildLodLevels, selectWindowPoints, type ProfilePoint } from './lod';
import {
  buildProfileMarkers,
  clampEleWindow,
  clampWindow,
  eleToY,
  hitTestMarkers,
  kmToX,
  panEleWindowByPixels,
  panWindowByPixels,
  pinchAxes,
  pointAtKm,
  xToKm,
  zoomEleWindowAtFocal,
  zoomWindowAtFocal,
  MIN_WINDOW_KM,
  type EleBounds,
  type EleWindow,
  type KmWindow,
  type PinchAxes,
  type ProfileMarkerKind,
} from './geometry';
import { poiColor, waypointColor } from './waypoint-category';

const PADDING = { top: spacing.md, right: spacing.md, bottom: spacing.xl, left: spacing.xxl };
/** Touch radius (px) for waypoint hit-testing. */
const WAYPOINT_TOUCH_RADIUS = 22;
/** Marker dot radius (px): standard vs. favorited (slightly larger). */
const MARKER_RADIUS = 4;
const FAVORITE_MARKER_RADIUS = 6;
/** POI tick radius (px) — smaller than a waypoint dot, and drawn hollow. */
const POI_MARKER_RADIUS = 3;
/**
 * Day-boundary tick: a thin full-height rule with a foot on the axis.
 *
 * Full height because a day boundary is a statement about the whole column —
 * everything left of it is today — and a foot on the axis so the boundary is
 * still findable when the rule is crossing a busy stretch of trace.
 */
const STOP_TICK_WIDTH = 1.5;
const STOP_TICK_FOOT_RADIUS = 3;
/** Ring thickness (px) of a hollow POI tick. */
const POI_MARKER_STROKE = 1.5;
/** Max window state pushes per second while a gesture is active. */
const WINDOW_THROTTLE_MS = 33;
/** Pixels a finger must travel before a drag becomes a pan (vs. a tap). */
const PAN_MIN_DISTANCE = 6;
/** Box width (px) reserved for a centered x-axis label. */
const X_LABEL_WIDTH = 52;
/** What a screen reader offers in place of the pinch and the drag. */
const ACCESSIBILITY_ACTIONS = [
  { name: 'zoomIn', label: 'Zoom in' },
  { name: 'zoomOut', label: 'Zoom out' },
  { name: 'ahead', label: 'Move further along the trail' },
  { name: 'back', label: 'Move back along the trail' },
];

/** A waypoint (or OSM point of interest) the profile can mark on the trace. */
export interface ProfileWaypoint {
  id: string;
  /** Waypoint type, or — for a POI — its category. */
  type: string;
  /** Defaults to 'waypoint'; 'poi' draws a hollow ring in the category colour. */
  kind?: ProfileMarkerKind;
  totalDistance?: number;
  elevation?: number;
}

/** A scrub readout (km + elevation) surfaced to the parent. */
export interface ProfileReadout {
  km: number;
  ele: number;
}

export interface ElevationProfileProps {
  /** Track points sorted ascending by `dist` (km). */
  points: ProfilePoint[];
  /** Trail length in km (window upper bound). */
  totalKm: number;
  /** Waypoints (and POI ticks) to mark on the trace. */
  waypoints?: ProfileWaypoint[];
  /** Starred waypoint ids — drawn larger, in the favorite color. */
  favoriteIds?: ReadonlySet<string>;
  /**
   * Waypoint ids the hiker has planned as resupply stops — drawn at the
   * favourite size in the planned colour, and they win where a waypoint is
   * both. Absent until a plan exists.
   */
  plannedIds?: ReadonlySet<string>;
  /** Display unit for the axis labels + scrub readout. */
  unit: DistanceUnit;
  /** Controlled visible window [startKm, endKm]. */
  window: KmWindow;
  /** Reports a new visible window (pan/zoom). */
  onWindowChange: (window: KmWindow) => void;
  /**
   * Controlled visible elevation range in metres — the y-axis. Not fitted to
   * the visible stretch: it changes only when the hiker zooms or pans it.
   */
  eleWindow: EleWindow;
  /** Limits the elevation window is kept inside (`eleBounds(points)`). */
  eleBounds: EleBounds;
  /** Reports a new elevation window (vertical pinch / drag). */
  onEleWindowChange: (window: EleWindow) => void;
  /**
   * On-trail km ranges to shade as translucent bands (e.g. an active custom
   * route's trail spans). Clipped to the visible window.
   */
  highlightRanges?: { startKm: number; endKm: number }[];
  /**
   * Off-track sections (`@lib/off-track`) in the same km as `points`: shaded
   * in the warning hue behind the trace, so where the ground has no formed
   * track shows at every zoom. Clipped to the visible window.
   */
  offTrackRanges?: readonly { startKm: number; endKm: number }[];
  /**
   * Day-boundary km of the hiker's plan, in the SAME (active) km space as
   * `points` — see `features/plan/plan-overlay`. Each one draws a tick; an
   * empty list (a guide with no plan) draws nothing.
   */
  stopKms?: number[];
  /** Current GPS position (km) — draws the position marker. */
  currentKm?: number | null;
  /** Tap on a marker: its id, and which kind of thing it marks. */
  onWaypointTap?: (id: string, kind: ProfileMarkerKind) => void;
  /** Crosshair scrub readout (null when cleared). */
  onScrub?: (readout: ProfileReadout | null) => void;
}

interface PlotMetrics {
  eleMin: number;
  eleRange: number;
  eleTicks: AxisTick[];
  distTicks: AxisTick[];
  chartWidth: number;
  chartHeight: number;
}

export function ElevationProfile({
  points,
  totalKm,
  waypoints,
  favoriteIds,
  plannedIds,
  unit,
  window,
  onWindowChange,
  eleWindow,
  eleBounds,
  onEleWindowChange,
  highlightRanges,
  offTrackRanges,
  stopKms,
  currentKm,
  onWaypointTap,
  onScrub,
}: ElevationProfileProps) {
  const { colors } = useTheme();
  const reduceMotion = useReduceMotion();
  const [size, setSize] = useState({ width: 320, height: 220 });
  // Held in km (not pixels) so the crosshair stays glued to its spot on the trail
  // while the window pans/zooms underneath it.
  const [crosshair, setCrosshair] = useState<{ km: number; ele: number } | null>(null);
  // A new track — another trail, or this one flipped, which renumbers every km
  // — would leave a km-held crosshair pointing at the mirrored spot.
  const crosshairPointsRef = useRef(points);
  useEffect(() => {
    if (crosshairPointsRef.current === points) return;
    crosshairPointsRef.current = points;
    setCrosshair(null);
  }, [points]);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) setSize({ width, height });
  }, []);

  const chartWidth = size.width - PADDING.left - PADDING.right;
  const chartHeight = size.height - PADDING.top - PADDING.bottom;
  const left = PADDING.left;
  /** Elevation unit suffix for the y-axis (feet for imperial users). */
  const eleSuffix = unit === 'mi' ? 'ft' : 'm';

  // --- LOD: precompute once, pick per zoom (no per-frame resampling) --------
  const lod = useMemo(() => buildLodLevels(points), [points]);

  // Points to draw for the window: the raw track when a zoomed slice fits the
  // budget (full detail), otherwise a slice of the right LOD level.
  const windowedPoints = useMemo(
    () => selectWindowPoints(points, lod, window.startKm, window.endKm, totalKm),
    [points, lod, window.startKm, window.endKm, totalKm],
  );

  // --- Chart metrics + Skia paths (rebuilt only when the window/size change) -
  const metrics = useMemo<PlotMetrics | null>(() => {
    if (windowedPoints.length === 0 || chartWidth <= 0 || chartHeight <= 0) return null;
    // The y domain is the hiker's elevation window, not the visible points'
    // min/max: fitting it to each stretch exaggerated every rise to full height.
    // Ticks are nice in the display unit (m / ft, km / mi) but positioned in the
    // chart's native domain (metres / km) so the pixel mapping below is unit-agnostic.
    const ele = elevationAxis(eleWindow.minM, eleWindow.maxM, unit, 4);
    const distTicks = distanceAxisTicks(window.startKm, window.endKm, unit, 5);
    const eleRange = ele.max - ele.min || 1;
    return { eleMin: ele.min, eleRange, eleTicks: ele.ticks, distTicks, chartWidth, chartHeight };
  }, [
    windowedPoints,
    chartWidth,
    chartHeight,
    window.startKm,
    window.endKm,
    eleWindow.minM,
    eleWindow.maxM,
    unit,
  ]);

  /** metres → plot y (unclamped: the plot is clipped, so the trace can leave it). */
  const yOf = useCallback(
    (ele: number) =>
      metrics
        ? eleToY(
            ele,
            { minM: metrics.eleMin, maxM: metrics.eleMin + metrics.eleRange },
            { top: PADDING.top, chartHeight },
          )
        : PADDING.top + chartHeight,
    [metrics, chartHeight],
  );

  const clampX = useCallback(
    (x: number) => Math.max(left, Math.min(left + chartWidth, x)),
    [left, chartWidth],
  );

  /** km → plot x, clamped to the plot edges. */
  const xOf = useCallback(
    (dist: number) =>
      clampX(kmToX(dist, { startKm: window.startKm, endKm: window.endKm }, { left, chartWidth })),
    [clampX, left, chartWidth, window.startKm, window.endKm],
  );

  const elevationPath = useMemo(() => {
    if (!metrics || windowedPoints.length === 0) return null;
    // SkPath is immutable since Skia 2.x's PathBuilder API: build the contour
    // on a builder, then detach the finished path from it.
    const builder = Skia.PathBuilder.Make();
    for (let i = 0; i < windowedPoints.length; i++) {
      const p = windowedPoints[i];
      // Unclamped: the plot is clipped, and pinning the neighbours just outside
      // the window to its edge would bend the line that crosses it.
      const x = kmToX(
        p.dist,
        { startKm: window.startKm, endKm: window.endKm },
        { left, chartWidth },
      );
      const y = yOf(p.ele);
      if (i === 0) builder.moveTo(x, y);
      else builder.lineTo(x, y);
    }
    const path = builder.detach();
    builder.dispose();
    return path;
  }, [metrics, windowedPoints, window.startKm, window.endKm, left, chartWidth, yOf]);

  const fillPath = useMemo(() => {
    if (!elevationPath) return null;
    const builder = Skia.PathBuilder.MakeFromPath(elevationPath);
    builder.lineTo(left + chartWidth, PADDING.top + chartHeight);
    builder.lineTo(left, PADDING.top + chartHeight);
    builder.close();
    const fill = builder.detach();
    builder.dispose();
    return fill;
  }, [elevationPath, left, chartWidth, chartHeight]);

  // Dispose native Skia Path objects when replaced or on unmount.
  useEffect(() => () => elevationPath?.dispose(), [elevationPath]);
  useEffect(() => () => fillPath?.dispose(), [fillPath]);

  // --- Waypoint marker pixel positions -------------------------------------
  const markers = useMemo(() => {
    if (!metrics || !waypoints) return [];
    return buildProfileMarkers(
      waypoints,
      {
        startKm: window.startKm,
        endKm: window.endKm,
        left,
        chartWidth,
        top: PADDING.top,
        chartHeight,
        eleMin: metrics.eleMin,
        eleRange: metrics.eleRange,
      },
      (wp) => {
        // POIs are never favouritable, so the kind check comes first: a hollow
        // ring in the category colour, deliberately smaller than a waypoint dot.
        if (wp.kind === 'poi') {
          return { color: poiColor(wp.type, colors), radius: POI_MARKER_RADIUS, fill: false };
        }
        // Planned beats favourite: the plan is the rarer, more deliberate
        // signal, and it borrows the favourite radius so only the colour differs.
        if (plannedIds?.has(wp.id)) {
          return { color: colors.resupplyPlanned, radius: FAVORITE_MARKER_RADIUS };
        }
        return favoriteIds?.has(wp.id)
          ? { color: colors.waypointFavorite, radius: FAVORITE_MARKER_RADIUS }
          : { color: waypointColor(wp.type, colors), radius: MARKER_RADIUS };
      },
    );
  }, [
    metrics,
    waypoints,
    favoriteIds,
    plannedIds,
    window.startKm,
    window.endKm,
    left,
    chartWidth,
    chartHeight,
    colors,
  ]);

  const gridLines = useMemo(() => {
    if (!metrics) return [];
    const { eleTicks, distTicks } = metrics;
    const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
    for (const tick of eleTicks) {
      const y = yOf(tick.pos);
      lines.push({ x1: left, y1: y, x2: left + chartWidth, y2: y });
    }
    for (const tick of distTicks) {
      const x = xOf(tick.pos);
      lines.push({ x1: x, y1: PADDING.top, x2: x, y2: PADDING.top + chartHeight });
    }
    return lines;
  }, [metrics, left, chartWidth, chartHeight, xOf, yOf]);

  // Translucent bands for highlighted km ranges (active route's trail spans),
  // clipped to the visible window. `xOf` clamps to the plot edges.
  const highlightBands = useMemo(() => {
    if (!metrics || !highlightRanges || highlightRanges.length === 0) return [];
    const bands: { x: number; width: number }[] = [];
    for (const r of highlightRanges) {
      if (r.endKm < window.startKm || r.startKm > window.endKm) continue;
      const x1 = xOf(Math.max(r.startKm, window.startKm));
      const x2 = xOf(Math.min(r.endKm, window.endKm));
      if (x2 > x1) bands.push({ x: x1, width: x2 - x1 });
    }
    return bands;
  }, [metrics, highlightRanges, window.startKm, window.endKm, xOf]);

  // Off-track bands, clipped like the highlight bands above.
  const offTrackBands = useMemo(() => {
    if (!metrics || !offTrackRanges || offTrackRanges.length === 0) return [];
    const bands: { x: number; width: number }[] = [];
    for (const r of offTrackRanges) {
      if (r.endKm < window.startKm || r.startKm > window.endKm) continue;
      const x1 = xOf(Math.max(r.startKm, window.startKm));
      const x2 = xOf(Math.min(r.endKm, window.endKm));
      // At least a pixel wide, so a short section still shows on a whole-trail view.
      if (x2 >= x1) bands.push({ x: x1, width: Math.max(1, x2 - x1) });
    }
    return bands;
  }, [metrics, offTrackRanges, window.startKm, window.endKm, xOf]);

  // Day boundaries, km-anchored like everything else here: they pan and zoom
  // with the trail and simply leave the plot when scrolled past. Off-window
  // boundaries are dropped rather than clamped — `xOf` pins to the plot edge,
  // and a tick stuck against the axis would read as a boundary that is there.
  const stopTickXs = useMemo(() => {
    if (!metrics || !stopKms || stopKms.length === 0) return [];
    return stopKms.filter((km) => km >= window.startKm && km <= window.endKm).map((km) => xOf(km));
  }, [metrics, stopKms, window.startKm, window.endKm, xOf]);

  // GPS marker + scrub crosshair are both km-anchored: they follow the trail
  // under pan/zoom and disappear once scrolled out of the visible window.
  const currentPositionX = useMemo(() => {
    if (currentKm == null || currentKm < window.startKm || currentKm > window.endKm) return null;
    return xOf(currentKm);
  }, [currentKm, window.startKm, window.endKm, xOf]);

  const crosshairX = useMemo(() => {
    if (!crosshair || crosshair.km < window.startKm || crosshair.km > window.endKm) return null;
    return xOf(crosshair.km);
  }, [crosshair, window.startKm, window.endKm, xOf]);

  // --- Gesture plumbing -----------------------------------------------------
  // Everything the gesture handlers need is read through refs, so the handlers
  // (and therefore the `gesture` object) never change identity while a drag is
  // in flight — gesture-handler cancels an in-progress gesture if the
  // GestureDetector's config is swapped out.
  const windowRef = useRef(window);
  const eleWindowRef = useRef(eleWindow);
  const eleBoundsRef = useRef(eleBounds);
  const layoutRef = useRef({ left, chartWidth, top: PADDING.top, chartHeight });
  const onWindowChangeRef = useRef(onWindowChange);
  const onEleWindowChangeRef = useRef(onEleWindowChange);
  /** Latest render state for tap handling (avoids stale gesture closures). */
  const tapStateRef = useRef({ metrics, markers, points, onWaypointTap, onScrub });
  const lastPushRef = useRef(0);
  const reduceMotionRef = useRef(reduceMotion);
  const totalKmRef = useRef(totalKm);

  // Refs may not be written during render, so they are refreshed in a *layout*
  // effect (no dep array — every commit). Layout effects run synchronously on
  // commit, before anything is painted or can be touched, so a gesture still
  // cannot observe a frame-old window, layout or callback.
  useLayoutEffect(() => {
    windowRef.current = window;
    eleWindowRef.current = eleWindow;
    eleBoundsRef.current = eleBounds;
    layoutRef.current = { left, chartWidth, top: PADDING.top, chartHeight };
    onWindowChangeRef.current = onWindowChange;
    onEleWindowChangeRef.current = onEleWindowChange;
    tapStateRef.current = { metrics, markers, points, onWaypointTap, onScrub };
    reduceMotionRef.current = reduceMotion;
    totalKmRef.current = totalKm;
  });

  /**
   * Push the next km and/or elevation window. One throttle covers both, so a
   * diagonal pinch moves the two axes in the same frame.
   */
  const pushView = useCallback(
    (next: { window?: KmWindow; eleWindow?: EleWindow }, immediate: boolean) => {
      // Under reduce-motion, skip the continuous mid-gesture updates and only
      // settle the window when the gesture ends (immediate). The end frame is
      // recomputed from the gesture's own delta, so nothing is lost.
      if (!immediate && reduceMotionRef.current) return;
      const now = Date.now();
      if (!immediate && now - lastPushRef.current < WINDOW_THROTTLE_MS) return;
      lastPushRef.current = now;
      if (next.window) {
        onWindowChangeRef.current(
          clampWindow(next.window.startKm, next.window.endKm, totalKmRef.current),
        );
      }
      if (next.eleWindow) {
        onEleWindowChangeRef.current(
          clampEleWindow(next.eleWindow.minM, next.eleWindow.maxM, eleBoundsRef.current),
        );
      }
    },
    [],
  );

  /** Windows + pinch focal point + pinch axes snapshotted when the gesture started. */
  const gestureBaseRef = useRef<{
    window: KmWindow;
    eleWindow: EleWindow;
    focalX: number;
    focalY: number;
    axes: PinchAxes;
  } | null>(null);
  /** Which axes the next pinch zooms, read off where its two fingers landed. */
  const pinchAxesRef = useRef<PinchAxes>({ x: true, y: false });

  const recordPinchFingers = useCallback((dx: number, dy: number) => {
    pinchAxesRef.current = pinchAxes(dx, dy);
  }, []);

  const beginGesture = useCallback((focalX: number, focalY: number) => {
    gestureBaseRef.current = {
      window: windowRef.current,
      eleWindow: eleWindowRef.current,
      focalX,
      focalY,
      axes: pinchAxesRef.current,
    };
  }, []);

  const applyPan = useCallback(
    (translationX: number, translationY: number, immediate: boolean) => {
      const base = gestureBaseRef.current;
      if (!base) return;
      const layout = layoutRef.current;
      pushView(
        {
          window: panWindowByPixels(
            base.window,
            translationX,
            layout.chartWidth,
            totalKmRef.current,
          ),
          // A no-op until the elevation is zoomed in: the default window
          // already spans floor to ceiling, so there is nowhere to pan it.
          eleWindow: panEleWindowByPixels(
            base.eleWindow,
            translationY,
            layout.chartHeight,
            eleBoundsRef.current,
          ),
        },
        immediate,
      );
    },
    [pushView],
  );

  const applyPinch = useCallback(
    (scale: number, immediate: boolean) => {
      const base = gestureBaseRef.current;
      if (!base) return;
      const layout = layoutRef.current;
      pushView(
        {
          window: base.axes.x
            ? zoomWindowAtFocal(
                base.window,
                scale,
                base.focalX,
                layout,
                totalKmRef.current,
                MIN_WINDOW_KM,
              )
            : undefined,
          eleWindow: base.axes.y
            ? zoomEleWindowAtFocal(base.eleWindow, scale, base.focalY, layout, eleBoundsRef.current)
            : undefined,
        },
        immediate,
      );
    },
    [pushView],
  );

  const handleTap = useCallback((tapX: number, tapY: number) => {
    const s = tapStateRef.current;
    if (!s.metrics) return;
    const hitId = hitTestMarkers(s.markers, tapX, tapY, WAYPOINT_TOUCH_RADIUS);
    if (hitId && s.onWaypointTap) {
      const hit = s.markers.find((m) => m.id === hitId);
      s.onWaypointTap(hitId, hit?.kind ?? 'waypoint');
      return;
    }
    const layout = layoutRef.current;
    const km = xToKm(tapX, windowRef.current, layout);
    // Off the full track, not the drawn LOD, so the readout is exact at any
    // zoom. A tap on the axis reads the end of the plot nearest to it.
    const { startKm, endKm } = windowRef.current;
    const at = pointAtKm(s.points, Math.max(startKm, Math.min(endKm, km)));
    if (!at) return;
    setCrosshair({ km: at.dist, ele: at.ele });
    s.onScrub?.({ km: at.dist, ele: at.ele });
  }, []);

  // Gesture Handler 3's hook API (#315; the `Gesture.Pan()` builders are
  // deprecated). Each config is memoised on the ref-backed, stable callbacks,
  // so it is built once per mount: the hooks re-send a gesture's config to the
  // native handler whenever the config object changes, and the old builder
  // gesture was likewise built once so a window change could never touch a
  // drag in flight (see the note above).
  // `runOnJS: true` has Gesture Handler call the callbacks on the JS thread
  // itself. Each one only ever hopped to JS to update React state, so nothing
  // needs the UI thread: there are no worklets here to mis-mark, and no
  // Reanimated `runOnJS` (deprecated in Reanimated 4) to wrap them.
  // Callback names follow the v3 rename: onStart → onActivate, onEnd →
  // onDeactivate (both still fire only for a gesture that became active, and
  // onDeactivate fires on cancel too, as onEnd did).
  //
  // One finger drags the trail: along the x-axis, and up/down once the
  // elevation is zoomed in. `maxPointers: 1` keeps a second finger from
  // stealing the pinch.
  const panConfig = useMemo<PanGestureConfig>(
    () => ({
      runOnJS: true,
      minDistance: PAN_MIN_DISTANCE,
      maxPointers: 1,
      onActivate: () => {
        beginGesture(0, 0);
      },
      onUpdate: (e) => {
        applyPan(e.translationX, e.translationY, false);
      },
      onDeactivate: (e) => {
        applyPan(e.translationX, e.translationY, true);
      },
    }),
    [beginGesture, applyPan],
  );

  // Pinch zooms distance, elevation or both, depending on how the two fingers
  // were placed (`pinchAxes`): their positions are only in the touch events,
  // so they are recorded as the second finger lands, before the pinch starts.
  const pinchConfig = useMemo<PinchGestureConfig>(
    () => ({
      runOnJS: true,
      onTouchesDown: (e) => {
        if (e.allTouches.length < 2) return;
        const [a, b] = e.allTouches;
        recordPinchFingers(b.x - a.x, b.y - a.y);
      },
      onActivate: (e) => {
        beginGesture(e.focalX, e.focalY);
      },
      onUpdate: (e) => {
        applyPinch(e.scale, false);
      },
      onDeactivate: (e) => {
        applyPinch(e.scale, true);
      },
    }),
    [beginGesture, recordPinchFingers, applyPinch],
  );

  const tapConfig = useMemo<TapGestureConfig>(
    () => ({
      runOnJS: true,
      maxDistance: 12,
      onDeactivate: (e) => {
        handleTap(e.x, e.y);
      },
    }),
    [handleTap],
  );

  const pan = usePanGesture(panConfig);
  const pinch = usePinchGesture(pinchConfig);
  const tap = useTapGesture(tapConfig);
  // Was `Gesture.Simultaneous(Gesture.Race(pinch, pan), tap)`: v3 calls Race
  // "competing".
  const gesture = useSimultaneousGestures(useCompetingGestures(pinch, pan), tap);

  // --- Screen reader --------------------------------------------------------
  // The canvas says nothing by itself and the axis labels are bare numbers.
  const summary = useMemo(() => {
    const { startKm, endKm } = window;
    const eles = windowedPoints.filter((p) => p.dist >= startKm && p.dist <= endKm);
    const heights = [pointAtKm(points, startKm), ...eles, pointAtKm(points, endKm)]
      .filter((p) => p != null)
      .map((p) => p.ele);
    const parts = [
      `Elevation profile from ${formatDistance(startKm, unit)} to ${formatDistance(endKm, unit)}`,
    ];
    if (heights.length > 0) {
      parts.push(
        `lowest ${formatElevation(Math.min(...heights), unit)}`,
        `highest ${formatElevation(Math.max(...heights), unit)}`,
      );
    }
    if (currentKm != null) {
      const here = pointAtKm(points, currentKm);
      parts.push(
        `you are at ${formatDistance(currentKm, unit)}` +
          (here ? `, ${formatElevation(here.ele, unit)}` : ''),
      );
    }
    return parts.join('; ');
  }, [points, windowedPoints, window, unit, currentKm]);

  const onAccessibilityAction = useCallback(
    (e: AccessibilityActionEvent) => {
      const w = windowRef.current;
      const { left: x, chartWidth: width } = layoutRef.current;
      const zoom = (scale: number) =>
        zoomWindowAtFocal(
          w,
          scale,
          x + width / 2,
          layoutRef.current,
          totalKmRef.current,
          MIN_WINDOW_KM,
        );
      const pan = (px: number) => panWindowByPixels(w, px, width, totalKmRef.current);
      const next = {
        zoomIn: () => zoom(2),
        zoomOut: () => zoom(0.5),
        // A drag to the left brings the trail ahead into view.
        ahead: () => pan(-width / 2),
        back: () => pan(width / 2),
      }[e.nativeEvent.actionName];
      if (next) pushView({ window: next() }, true);
    },
    [pushView],
  );

  if (points.length === 0 || !metrics) {
    return (
      <View style={[styles.empty, { backgroundColor: colors.surface }]} onLayout={onLayout}>
        <Text style={[styles.emptyText, { color: colors.textSecondary }]}>No elevation data</Text>
      </View>
    );
  }

  return (
    <View
      style={styles.container}
      onLayout={onLayout}
      accessible
      accessibilityRole="image"
      accessibilityLabel={summary}
      accessibilityActions={ACCESSIBILITY_ACTIONS}
      onAccessibilityAction={onAccessibilityAction}
    >
      <GestureDetector gesture={gesture}>
        <Canvas style={{ width: size.width, height: size.height }}>
          <Group>
            {gridLines.map((l, i) => (
              <Line
                key={`grid-${i}`}
                p1={vec(l.x1, l.y1)}
                p2={vec(l.x2, l.y2)}
                color={colors.chartGrid}
                strokeWidth={StyleSheet.hairlineWidth}
              />
            ))}
          </Group>

          {/* Active-route highlight bands (behind the trace + fill). */}
          {highlightBands.map((b, i) => (
            <Rect
              key={`hl-${i}`}
              x={b.x}
              y={PADDING.top}
              width={b.width}
              height={chartHeight}
              color={colors.chartFillTop}
            />
          ))}

          {/* Off-track sections, also behind the trace. */}
          {offTrackBands.map((b, i) => (
            <Rect
              key={`ot-${i}`}
              x={b.x}
              y={PADDING.top}
              width={b.width}
              height={chartHeight}
              color={colors.warning}
              opacity={0.18}
            />
          ))}

          {/* Clipped to the plot: with the elevation zoomed in, the trace runs
              off the top (or bottom) and must not draw over the axis labels. */}
          <Group clip={{ x: left, y: PADDING.top, width: chartWidth, height: chartHeight }}>
            {fillPath && (
              <Path path={fillPath}>
                <LinearGradient
                  start={vec(0, PADDING.top)}
                  end={vec(0, PADDING.top + chartHeight)}
                  colors={[colors.chartFillTop, colors.chartFillBottom]}
                />
              </Path>
            )}

            {elevationPath && (
              <Path
                path={elevationPath}
                color={colors.chartLine}
                style="stroke"
                strokeWidth={2}
                strokeCap="round"
                strokeJoin="round"
              />
            )}
          </Group>

          {/* Day boundaries, under the markers: a stop's own waypoint dot sits
              on this line and must stay readable on top of it. */}
          {stopTickXs.map((x, i) => (
            <Group key={`stop-${i}`}>
              <Line
                p1={vec(x, PADDING.top)}
                p2={vec(x, PADDING.top + chartHeight)}
                color={colors.accent}
                strokeWidth={STOP_TICK_WIDTH}
              />
              <Circle
                cx={x}
                cy={PADDING.top + chartHeight}
                r={STOP_TICK_FOOT_RADIUS}
                color={colors.accent}
              />
            </Group>
          ))}

          {markers.map((m) =>
            m.fill ? (
              <Circle key={m.id} cx={m.x} cy={m.y} r={m.radius} color={m.color} />
            ) : (
              <Circle
                key={m.id}
                cx={m.x}
                cy={m.y}
                r={m.radius}
                color={m.color}
                style="stroke"
                strokeWidth={POI_MARKER_STROKE}
              />
            ),
          )}

          {currentPositionX != null && (
            <Group>
              <Line
                p1={vec(currentPositionX, PADDING.top)}
                p2={vec(currentPositionX, PADDING.top + chartHeight)}
                color={colors.chartMarker}
                strokeWidth={2}
              />
              <Circle cx={currentPositionX} cy={PADDING.top} r={4} color={colors.chartMarker} />
            </Group>
          )}

          {crosshairX != null && (
            <Group>
              <Line
                p1={vec(crosshairX, PADDING.top)}
                p2={vec(crosshairX, PADDING.top + chartHeight)}
                color={colors.chartCrosshair}
                strokeWidth={StyleSheet.hairlineWidth}
              />
              <Circle cx={crosshairX} cy={PADDING.top} r={3} color={colors.chartCrosshair} />
            </Group>
          )}
        </Canvas>
      </GestureDetector>

      {/* Axis labels as RN Text for legible glyphs. */}
      <View style={styles.yLabels} pointerEvents="none">
        {metrics.eleTicks.map((tick) => {
          const y = yOf(tick.pos);
          return (
            <Text
              key={`y-${tick.pos}`}
              style={[styles.axisLabel, { color: colors.textSecondary, top: y - 6, left: 0 }]}
            >
              {tick.label}
              {eleSuffix}
            </Text>
          );
        })}
      </View>
      <View style={styles.xLabels} pointerEvents="none">
        {metrics.distTicks.map((tick) => (
          <Text
            key={`x-${tick.pos}`}
            numberOfLines={1}
            style={[
              styles.axisLabel,
              styles.xLabel,
              {
                color: colors.textSecondary,
                left: xOf(tick.pos) - X_LABEL_WIDTH / 2,
                bottom: 0,
              },
            ]}
          >
            {tick.label}
          </Text>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    position: 'relative',
  },
  empty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: {
    ...typography.caption,
  },
  yLabels: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
  },
  xLabels: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
  },
  axisLabel: {
    position: 'absolute',
    ...typography.caption,
    fontVariant: ['tabular-nums'],
  },
  // Fixed-width, centered box so multi-digit zoomed labels (e.g. "123.6") sit
  // on their tick instead of drifting right.
  xLabel: {
    width: X_LABEL_WIDTH,
    textAlign: 'center',
  },
});
