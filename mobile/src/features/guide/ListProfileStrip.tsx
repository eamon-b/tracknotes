/**
 * The whole trail's elevation as a thin strip pinned above the waypoint list:
 * where in the walk the rows on screen are, and a way to get to any other part
 * of it.
 *
 * It shows the silhouette (cut at the route's breaks, on the full profile's own
 * elevation axis, so a hill is as tall here as it is there), a band over the
 * stretch the rows on screen cover, a tick per listed place in its family's
 * colour, the hiker's position and the place being measured from. A tap or a
 * sideways drag scrolls the list there, reading off the km, the elevation and
 * the nearest row on the way; the list itself waits for the finger to pause or
 * lift, since a scroll back may have to start it again (`use-row-scroll`). To a screen reader it is one adjustable control
 * that steps through the list a screenful at a time.
 *
 * Only this component listens to the rows on screen (`visible-range`), so a
 * scroll never re-renders the list. The band and the drag line are plain views
 * around one Skia canvas, which redraws only when what it draws changes.
 */

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  StyleSheet,
  Text,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { Canvas, Circle, Line, Path, Skia, vec, type SkPath } from '@shopify/react-native-skia';
import {
  GestureDetector,
  useCompetingGestures,
  usePanGesture,
  useTapGesture,
  type PanGestureConfig,
  type TapGestureConfig,
} from 'react-native-gesture-handler';
import { formatDistance, formatElevation, type DistanceUnit } from '@lib/format-distance';
import { poiDisplayName } from '@lib/poi-display';
import { stretchShape } from '@lib/waypoint-legs';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import { defaultEleWindow, eleBounds, eleToY, pointAtKmOrEnd } from '../elevation/geometry';
import type { WaypointColorToken } from '../elevation/waypoint-category';
import type { ListRow } from './list-rows';
import { nearestRowIndex, stripKmAt, stripTicks, stripXAt } from './list-strip';
import type { VisibleRange } from './visible-range';

const STRIP_HEIGHT = 68;
/**
 * Clear of the screen's edges, where a sideways drag is the system's Back: the
 * ends of the trail, where the marker sits on a fresh guide, can be dragged from.
 */
const EDGE_INSET = 40;
/** The silhouette's box; the ticks have the space under it. */
const CHART = { top: spacing.sm, chartHeight: 46 };
const TICK_TOP = CHART.top + CHART.chartHeight + 3;
const TICK_HEIGHT = 7;
const TICK_WIDTH = 2;
/** Strip width per tick, so neighbouring ticks keep a gap between them. */
const TICK_SLOT_PX = 4;
/** Pixels per elevation sample pair: finer than this cannot be seen. */
const PX_PER_BIN = 2;
/** The band never gets thinner than this, however short the stretch on screen. */
const MIN_BAND_WIDTH = 4;
/** How long the readout stays once the finger lifts. */
const READOUT_LINGER_MS = 1500;
/** Sideways travel that starts a scrub, and vertical travel that rules one out. */
const SCRUB_START_PX = 6;
const SCRUB_FAIL_PX = 14;
/** Travel that rules out a tap, as on the full profile. */
const TAP_MAX_PX = 12;
/** How long a dragging finger rests before the list follows it. */
const SCRUB_PAUSE_MS = 90;

interface TrackPoint {
  dist: number;
  ele: number;
}

export interface ListProfileStripProps {
  /** The trail's display track, in km order; no strip without one. */
  points: TrackPoint[];
  /** `routeBreakStarts` for those same points. */
  breakStarts: ReadonlySet<number>;
  totalKm: number;
  /** False where the file had no heights: every one is stored as 0, which is not one to show. */
  hasElevation: boolean;
  /** Every row the list can show, folded ones included, in km order. */
  rows: readonly ListRow[];
  units: DistanceUnit;
  currentKm: number | null;
  /** Km of the place being measured from. */
  anchorKm: number | null;
  /** The rows on screen. */
  visible: VisibleRange;
  /** Bring the list to a row, by its index in `rows`. */
  onGoToRow: (index: number) => void;
  /** Move the list a screenful on (1) or back (-1). */
  onStep: (step: 1 | -1) => void;
}

interface Readout {
  x: number;
  km: number;
  ele: number | null;
  name: string | null;
}

export function ListProfileStrip(props: ListProfileStripProps) {
  // Imported routes can have no elevation track, and there is nothing to draw.
  if (props.points.length < 2 || !(props.totalKm > 0)) return null;
  return <Strip {...props} />;
}

function rowName(row: ListRow): string {
  return row.kind === 'poi' ? poiDisplayName(row.poi) : row.waypoint.name;
}

function Strip({
  points,
  breakStarts,
  totalKm,
  hasElevation,
  rows,
  units,
  currentKm,
  anchorKm,
  visible,
  onGoToRow,
  onStep,
}: ListProfileStripProps) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const [readout, setReadout] = useState<Readout | null>(null);
  const band = useSyncExternalStore(visible.subscribe, visible.get);

  const onLayout = useCallback((e: LayoutChangeEvent) => {
    // A hidden pane is laid out at 0; keep the width it will come back to.
    if (e.nativeEvent.layout.width > 0) setWidth(e.nativeEvent.layout.width);
  }, []);
  const plot = useMemo(
    () => ({ left: EDGE_INSET, chartWidth: Math.max(0, width - 2 * EDGE_INSET) }),
    [width],
  );

  // --- Scrubbing -------------------------------------------------------------
  // The gesture configs must keep one identity (a new one cancels a drag in
  // flight), so the handlers read the latest props through a ref, refreshed on
  // commit as the full profile does.
  const latestRef = useRef({ points, totalKm, hasElevation, rows, plot, onGoToRow });
  useLayoutEffect(() => {
    latestRef.current = { points, totalKm, hasElevation, rows, plot, onGoToRow };
  });
  /** The row this drag last scrolled to, so a finger moving within one row scrolls once. */
  const scrubbedRowRef = useRef(-1);
  /** Where the finger is, until the list has been scrolled there. */
  const pendingKmRef = useRef<number | null>(null);
  // One timer: the pause while the finger is down, the readout's linger after.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = null;
  }, []);
  useEffect(() => clearTimer, [clearTimer]);

  const scrollToFinger = useCallback(() => {
    const km = pendingKmRef.current;
    if (km == null) return;
    pendingKmRef.current = null;
    const s = latestRef.current;
    const index = nearestRowIndex(s.rows, km);
    if (index < 0 || index === scrubbedRowRef.current) return;
    scrubbedRowRef.current = index;
    s.onGoToRow(index);
  }, []);
  const scrubTo = useCallback(
    (x: number) => {
      const s = latestRef.current;
      if (!(s.plot.chartWidth > 0)) return;
      const km = stripKmAt(x, s.totalKm, s.plot);
      const index = nearestRowIndex(s.rows, km);
      setReadout({
        x: stripXAt(km, s.totalKm, s.plot),
        km,
        ele: s.hasElevation ? (pointAtKmOrEnd(s.points, km)?.ele ?? null) : null,
        name: index < 0 ? null : rowName(s.rows[index]),
      });
      pendingKmRef.current = km;
      clearTimer();
      timerRef.current = setTimeout(scrollToFinger, SCRUB_PAUSE_MS);
    },
    [clearTimer, scrollToFinger],
  );
  const endScrub = useCallback(() => {
    scrollToFinger();
    scrubbedRowRef.current = -1;
    clearTimer();
    timerRef.current = setTimeout(() => setReadout(null), READOUT_LINGER_MS);
  }, [clearTimer, scrollToFinger]);

  const panConfig = useMemo<PanGestureConfig>(
    () => ({
      runOnJS: true,
      maxPointers: 1,
      activeOffsetX: [-SCRUB_START_PX, SCRUB_START_PX],
      failOffsetY: [-SCRUB_FAIL_PX, SCRUB_FAIL_PX],
      onActivate: (e) => {
        scrubTo(e.x);
      },
      onUpdate: (e) => {
        scrubTo(e.x);
      },
      onDeactivate: () => {
        endScrub();
      },
    }),
    [scrubTo, endScrub],
  );
  const tapConfig = useMemo<TapGestureConfig>(
    () => ({
      runOnJS: true,
      maxDistance: TAP_MAX_PX,
      onDeactivate: (e) => {
        scrubTo(e.x);
        endScrub();
      },
    }),
    [scrubTo, endScrub],
  );
  const gesture = useCompetingGestures(usePanGesture(panConfig), useTapGesture(tapConfig));

  const onAccessibilityAction = (event: AccessibilityActionEvent) => {
    if (event.nativeEvent.actionName === 'increment') onStep(1);
    if (event.nativeEvent.actionName === 'decrement') onStep(-1);
  };

  const bandLeft = band ? stripXAt(band.startKm, totalKm, plot) : 0;
  const bandRight = band ? stripXAt(band.endKm, totalKm, plot) : 0;
  const bandWidth = Math.max(MIN_BAND_WIDTH, bandRight - bandLeft);

  return (
    <GestureDetector gesture={gesture}>
      <View
        collapsable={false}
        onLayout={onLayout}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={hasElevation ? 'Elevation of the whole trail' : 'The whole trail'}
        accessibilityHint="Moves through the list"
        accessibilityValue={{
          text: band
            ? `Showing ${formatDistance(band.startKm, units)} to ${formatDistance(band.endKm, units)} of ${formatDistance(totalKm, units)}`
            : `${formatDistance(totalKm, units)} in all`,
        }}
        accessibilityActions={ADJUST_ACTIONS}
        onAccessibilityAction={onAccessibilityAction}
        style={[styles.strip, { borderBottomColor: colors.border }]}
      >
        {width > 0 && (
          <>
            {band && (
              <View
                testID="list-strip-band"
                style={[
                  styles.band,
                  {
                    // Held inside the plot, so the last stretch keeps its least width.
                    left: Math.min(bandLeft, plot.left + plot.chartWidth - MIN_BAND_WIDTH),
                    width: bandWidth,
                    backgroundColor: colors.accentSubtle,
                    borderColor: colors.accent,
                  },
                ]}
              />
            )}
            <StripCanvas
              points={points}
              breakStarts={breakStarts}
              totalKm={totalKm}
              hasElevation={hasElevation}
              rows={rows}
              width={width}
              plot={plot}
              currentKm={currentKm}
              anchorKm={anchorKm}
            />
            {readout && (
              <View
                style={[
                  styles.scrubLine,
                  { left: readout.x, backgroundColor: colors.chartCrosshair },
                ]}
              />
            )}
          </>
        )}
        {readout && (
          <View
            pointerEvents="none"
            style={[
              styles.readout,
              // On the side the finger is not.
              readout.x > width / 2 ? styles.readoutLeft : styles.readoutRight,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
            ]}
          >
            {/* Two texts, so a height that does not fit beside the km at a large
                text size goes under it whole: "59…" would read as 59 m. */}
            <View style={styles.readoutFigures}>
              <Text style={[styles.readoutText, { color: colors.textPrimary }]}>
                {formatDistance(readout.km, units)}
              </Text>
              {readout.ele != null && (
                <Text style={[styles.readoutText, { color: colors.textPrimary }]}>
                  {formatElevation(readout.ele, units)}
                </Text>
              )}
            </View>
            {readout.name != null && (
              <Text style={[styles.readoutName, { color: colors.textSecondary }]} numberOfLines={1}>
                {readout.name}
              </Text>
            )}
          </View>
        )}
      </View>
    </GestureDetector>
  );
}

const ADJUST_ACTIONS = [{ name: 'increment' }, { name: 'decrement' }];

/** The drawing itself, memoised apart from the band and the readout that move over it. */
const StripCanvas = React.memo(function StripCanvas({
  points,
  breakStarts,
  totalKm,
  hasElevation,
  rows,
  width,
  plot,
  currentKm,
  anchorKm,
}: Pick<
  ListProfileStripProps,
  'points' | 'breakStarts' | 'totalKm' | 'hasElevation' | 'rows' | 'currentKm' | 'anchorKm'
> & { width: number; plot: { left: number; chartWidth: number } }) {
  const { colors } = useTheme();

  const silhouette = useMemo(() => {
    const axis = defaultEleWindow(eleBounds(points));
    const bins = Math.max(1, Math.floor(plot.chartWidth / PX_PER_BIN));
    const line = Skia.PathBuilder.Make();
    const fill = Skia.PathBuilder.Make();
    const base = CHART.top + CHART.chartHeight;
    const shape = hasElevation ? stretchShape(points, 0, totalKm, bins, breakStarts) : [];
    for (const stretch of shape) {
      const at = stretch.map((p) => ({
        x: plot.left + p.x * plot.chartWidth,
        y: eleToY(p.ele, axis, CHART),
      }));
      fill.moveTo(at[0].x, base);
      at.forEach(({ x, y }, i) => {
        if (i === 0) line.moveTo(x, y);
        else line.lineTo(x, y);
        fill.lineTo(x, y);
      });
      fill.lineTo(at[at.length - 1].x, base);
      fill.close();
    }
    const paths = { line: line.detach(), fill: fill.detach() };
    line.dispose();
    fill.dispose();
    return paths;
  }, [points, breakStarts, totalKm, hasElevation, plot]);

  // One path per colour rather than a node per tick.
  const ticks = useMemo(() => {
    const byToken = new Map<WaypointColorToken, number[]>();
    for (const { x, token } of stripTicks(rows, totalKm, plot, TICK_SLOT_PX)) {
      byToken.set(token, [...(byToken.get(token) ?? []), x]);
    }
    return [...byToken].map(([token, xs]): { token: WaypointColorToken; path: SkPath } => {
      const builder = Skia.PathBuilder.Make();
      for (const x of xs) {
        builder.moveTo(x, TICK_TOP);
        builder.lineTo(x, TICK_TOP + TICK_HEIGHT);
      }
      const path = builder.detach();
      builder.dispose();
      return { token, path };
    });
  }, [rows, totalKm, plot]);

  // Dispose native Skia paths when replaced or on unmount.
  useEffect(
    () => () => {
      silhouette.line.dispose();
      silhouette.fill.dispose();
    },
    [silhouette],
  );
  useEffect(() => () => ticks.forEach(({ path }) => path.dispose()), [ticks]);

  const rule = (km: number, color: string) => {
    const x = stripXAt(km, totalKm, plot);
    return (
      <>
        <Line
          p1={vec(x, CHART.top)}
          p2={vec(x, TICK_TOP + TICK_HEIGHT)}
          color={color}
          strokeWidth={2}
        />
        <Circle cx={x} cy={CHART.top} r={4} color={color} />
      </>
    );
  };

  return (
    <Canvas style={{ width, height: STRIP_HEIGHT }} pointerEvents="none">
      <Path path={silhouette.fill} color={colors.chartFillTop} />
      <Path
        path={silhouette.line}
        color={colors.chartLine}
        style="stroke"
        strokeWidth={1.5}
        strokeJoin="round"
      />
      {ticks.map(({ token, path }) => (
        <Path
          key={token}
          path={path}
          color={colors[token]}
          style="stroke"
          strokeWidth={TICK_WIDTH}
        />
      ))}
      {anchorKm != null && rule(anchorKm, colors.accent)}
      {currentKm != null && rule(currentKm, colors.gps)}
    </Canvas>
  );
});

const styles = StyleSheet.create({
  strip: {
    height: STRIP_HEIGHT,
    // The readout can outgrow the strip at a large text size, and then lies over the list.
    zIndex: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  band: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    borderLeftWidth: 1,
    borderRightWidth: 1,
  },
  scrubLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
  },
  readout: {
    position: 'absolute',
    top: spacing.xs,
    maxWidth: '45%',
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radii.sm,
    borderWidth: StyleSheet.hairlineWidth,
  },
  readoutLeft: { left: spacing.xs },
  readoutRight: { right: spacing.xs },
  readoutFigures: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.sm },
  readoutText: { ...typography.dataSmall },
  readoutName: { ...typography.caption },
});
