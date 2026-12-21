/**
 * The route being drawn: its points, the mode the next tap uses, undo, and the
 * search for a leg along paths, which can take a moment.
 *
 * One tap is looked for at a time. Taps made while a search runs are ignored
 * (the bar says it is searching), and Undo or closing the builder stops it. A
 * leg that cannot be found adds nothing: the bar says why, and offers the same
 * tap as a straight line, so the app never draws one the hiker did not ask for.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PlanDirection } from '@lib/plan-direction';
import { findPathLeg, findPathStart } from '../../services/path-router';
import {
  addAlongPath,
  addAlongTrail,
  addStraight,
  PATH_FAILURE_TEXT,
  startAtPosition,
  type LatLon,
} from './route-builder';
import {
  computeRouteLegs,
  routePointsToNobo,
  type RouteLegMode,
  type RoutePointInput,
  type RouteTrackPoint,
} from './route-geometry';

export interface RouteBuilderInput {
  track: RouteTrackPoint[];
  breakStarts: ReadonlySet<number>;
  /** Which way `track` runs, and its length: a flip mirrors the points' km. */
  direction: PlanDirection;
  trackKm: number;
  /** The offline pack the guide's map uses, when one is on the phone. */
  packId: string | null;
  position: LatLon | null;
  /** Turn GPS on. */
  startGps: () => void;
  /** Why there is no fix, once GPS has said. */
  gpsError: string | null;
}

export interface RouteBuilder {
  active: boolean;
  mode: RouteLegMode;
  setMode: (mode: RouteLegMode) => void;
  points: RoutePointInput[];
  totalKm: number;
  /** Length the last tap added; null before there is a leg. */
  lastKm: number | null;
  ascentM: number;
  descentM: number;
  /** Some of the route is off the trail, where the climb is not known. */
  climbPartial: boolean;
  /** A leg along paths is being looked for. */
  searching: boolean;
  /** Why the last tap added nothing. */
  problem: string | null;
  /** Whether that tap can be added as a straight line instead. */
  canGoStraight: boolean;
  /** Waiting for a GPS fix to start from. */
  locating: boolean;
  canUndo: boolean;
  open: () => void;
  close: () => void;
  tap: (lat: number, lon: number) => void;
  undo: () => void;
  startHere: () => void;
  /** Draw to the first point again, in the current mode. */
  backToStart: () => void;
  /** Add the tap that found no path as a straight line instead. */
  straightInstead: () => void;
}

const NO_POINTS: RoutePointInput[] = [];

export function useRouteBuilder(input: RouteBuilderInput): RouteBuilder {
  const { track, breakStarts, direction, trackKm, packId, position, startGps, gpsError } = input;
  const [active, setActive] = useState(false);
  const [mode, setModeState] = useState<RouteLegMode>('trail');
  /** The route after each tap, oldest first; undo drops the last. */
  const [history, setHistory] = useState<RoutePointInput[][]>([]);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState<{ text: string; tap: LatLon } | null>(null);
  const [locating, setLocating] = useState(false);
  const search = useRef<AbortController | null>(null);

  const [drawnDirection, setDrawnDirection] = useState(direction);
  if (drawnDirection !== direction) {
    setDrawnDirection(direction);
    // The conversion is its own inverse, so it serves both ways round.
    setHistory((h) => h.map((points) => routePointsToNobo(points, 'SOBO', trackKm)));
  }

  const points = history[history.length - 1] ?? NO_POINTS;

  const stopSearch = useCallback(() => {
    search.current?.abort();
    search.current = null;
    setSearching(false);
  }, []);
  useEffect(() => () => search.current?.abort(), []);

  const reset = useCallback(() => {
    stopSearch();
    setHistory([]);
    setFailed(null);
    setLocating(false);
  }, [stopSearch]);

  const open = useCallback(() => {
    reset();
    setActive(true);
  }, [reset]);
  const close = useCallback(() => {
    reset();
    setActive(false);
  }, [reset]);

  const push = useCallback((add: (current: RoutePointInput[]) => RoutePointInput[]) => {
    setHistory((h) => [...h, add(h[h.length - 1] ?? NO_POINTS)]);
    setFailed(null);
    setLocating(false);
  }, []);

  const tap = useCallback(
    (lat: number, lon: number) => {
      if (search.current) return;
      const at = { lat, lon };
      if (mode === 'straight') {
        push((current) => addStraight(current, at));
        return;
      }
      if (mode === 'trail') {
        push((current) => addAlongTrail(current, at, track, breakStarts));
        return;
      }
      const controller = new AbortController();
      const options = { packId, signal: controller.signal };
      search.current = controller;
      setSearching(true);
      setFailed(null);
      setLocating(false); // the tap is the start, not the fix that was awaited
      const last = points[points.length - 1];
      type Add = (current: RoutePointInput[]) => RoutePointInput[];
      const found: Promise<Add | string> = last
        ? findPathLeg(last, at, options).then((r) =>
            r.ok ? (current) => addAlongPath(current, r.route) : PATH_FAILURE_TEXT[r.reason],
          )
        : findPathStart(at, options).then((r) =>
            r.ok
              ? () => addStraight([], r.at)
              : // The tap is the start here, so "the last point" would mislead.
                PATH_FAILURE_TEXT[r.reason === 'no-path-at-start' ? 'no-path-at-end' : r.reason],
          );
      found
        .catch(() => 'Couldn’t follow paths here.')
        .then((result) => {
          if (search.current !== controller) return; // undone or closed meanwhile
          search.current = null;
          setSearching(false);
          if (typeof result === 'string') setFailed({ text: result, tap: at });
          else push(result);
        });
    },
    [mode, points, track, breakStarts, packId, push],
  );

  const undo = useCallback(() => {
    setFailed(null);
    setLocating(false);
    if (search.current) stopSearch();
    else setHistory((h) => h.slice(0, -1));
  }, [stopSearch]);

  const setMode = useCallback((next: RouteLegMode) => {
    setModeState(next);
    setFailed(null);
  }, []);

  const startHere = useCallback(() => {
    if (position) push(() => startAtPosition(position, mode, track, breakStarts));
    else {
      setLocating(true);
      startGps();
    }
  }, [position, mode, track, breakStarts, push, startGps]);
  // The fix that was waited for has arrived.
  if (locating && position) push(() => startAtPosition(position, mode, track, breakStarts));

  const first = points[0];
  const backToStart = useCallback(() => {
    if (first) tap(first.lat, first.lon);
  }, [first, tap]);

  const straightInstead = useCallback(() => {
    if (failed) push((current) => addStraight(current, failed.tap));
  }, [failed, push]);

  const legs = useMemo(
    () => computeRouteLegs(points, track, breakStarts),
    [points, track, breakStarts],
  );
  // What the last tap added can be two legs: a hop, then the way along.
  const legsBefore = Math.max(0, (history[history.length - 2]?.length ?? 0) - 1);
  const sum = (of: 'distanceKm' | 'ascentM' | 'descentM', from = 0) =>
    legs.slice(from).reduce((total, leg) => total + leg[of], 0);

  return {
    active,
    mode,
    setMode,
    points,
    totalKm: sum('distanceKm'),
    lastKm: legs.length > 0 ? sum('distanceKm', legsBefore) : null,
    ascentM: sum('ascentM'),
    descentM: sum('descentM'),
    climbPartial: legs.some((leg) => leg.mode !== 'trail'),
    searching,
    problem: failed?.text ?? (locating ? gpsError : null),
    canGoStraight: failed !== null,
    locating: locating && gpsError === null,
    canUndo: history.length > 0 || searching,
    open,
    close,
    tap,
    undo,
    startHere,
    backToStart,
    straightInstead,
  };
}
