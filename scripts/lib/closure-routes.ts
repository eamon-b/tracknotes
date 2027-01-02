/**
 * Which of DOC's tracks, huts and campsites belong to which of our trails, by
 * where they lie. In NZTM metres. Runs on Node's type stripping.
 */

import { splitAtRouteBreaks } from '../../src/lib/route-breaks.ts';
import type { RouteBreak } from '../../src/lib/trail-types.ts';
import type { XY } from './closure-sources.ts';
import { toNztm } from './nztm.ts';

interface Point {
  lat: number;
  lon: number;
}

/** The parts of a built trail that draw a route. */
export interface TrailRoutes {
  track: { points: Point[]; breaks?: RouteBreak[] };
  alternates?: { points: Point[] }[];
  sideTrips?: { points: Point[] }[];
}

/** How far a DOC line may lie from ours and still be the same track: both are generalised. */
const SAME_TRACK_M = 50;
/**
 * A DOC track is on a route when this much of it runs along one, or half of it
 * does. One that only crosses a route squarely shares twice `SAME_TRACK_M`.
 */
const MIN_SHARED_M = 200;

export function routeLines(trail: TrailRoutes): XY[][] {
  const parts = [
    ...splitAtRouteBreaks(trail.track.points, trail.track.breaks, 'points'),
    ...[...(trail.alternates ?? []), ...(trail.sideTrips ?? [])].map(v => v.points),
  ];
  return parts.map(points =>
    points.map(p => {
      const { x, y } = toNztm(p.lat, p.lon);
      return [x, y] as XY;
    })
  );
}

/** Points along a line no more than `step` metres apart, its own vertices included. */
export function resample(line: XY[], step: number): XY[] {
  const out: XY[] = line.length > 0 ? [line[0]] : [];
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = line[i - 1];
    const [bx, by] = line[i];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 1; k <= n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}

/** Every trail's route in one grid, to ask which trails pass near a point. */
export class RouteIndex {
  private cells = new Map<string, { trail: string; x: number; y: number }[]>();
  private cell: number;

  constructor(trails: { id: string; lines: XY[][] }[], cell = SAME_TRACK_M) {
    this.cell = cell;
    for (const { id, lines } of trails) {
      for (const line of lines) {
        for (const [x, y] of resample(line, Math.min(25, cell / 2))) {
          const key = `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
          const bucket = this.cells.get(key);
          if (bucket) bucket.push({ trail: id, x, y });
          else this.cells.set(key, [{ trail: id, x, y }]);
        }
      }
    }
  }

  near([x, y]: XY, metres: number): Set<string> {
    const out = new Set<string>();
    const reach = Math.ceil(metres / this.cell);
    const [cx, cy] = [Math.floor(x / this.cell), Math.floor(y / this.cell)];
    for (let i = cx - reach; i <= cx + reach; i++) {
      for (let j = cy - reach; j <= cy + reach; j++) {
        for (const p of this.cells.get(`${i},${j}`) ?? []) {
          if (!out.has(p.trail) && Math.hypot(p.x - x, p.y - y) <= metres) out.add(p.trail);
        }
      }
    }
    return out;
  }

  /** The trails a DOC line runs along, as opposed to crossing or meeting. */
  along(lines: XY[][]): string[] {
    const shared = new Map<string, number>();
    let length = 0;
    for (const line of lines) {
      const points = resample(line, 25);
      for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const step = Math.hypot(b[0] - a[0], b[1] - a[1]);
        length += step;
        for (const id of this.near(b, SAME_TRACK_M)) shared.set(id, (shared.get(id) ?? 0) + step);
      }
    }
    return [...shared].filter(([, m]) => m >= Math.min(MIN_SHARED_M, length / 2)).map(([id]) => id);
  }
}
