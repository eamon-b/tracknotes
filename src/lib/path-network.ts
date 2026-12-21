/**
 * Routing over the paths and roads the basemap draws.
 *
 * The app's basemap tiles (Protomaps, OpenStreetMap data) hold every mapped
 * path as lines, so a route along them can be found on the device from the
 * tiles the map already uses: online from the tile worker, and with no signal
 * from the downloaded pack. No routing service is asked, and nobody is told
 * where the hiker is planning to go.
 *
 * Tiles are drawn, not routed, so the network has to be put back together:
 *
 * - Lines are cut at tile edges, with an overlap. Each is clipped to its own
 *   tile and the cut ends are joined to the neighbour's.
 * - OSM's junction nodes are gone. Two lines meet where they share a vertex,
 *   where one's end lands on the other (a junction vertex on the through road
 *   may have been simplified away), or where they cross.
 * - A bridge or tunnel meets others only at its ends, so a path under a road
 *   bridge is not a turning.
 *
 * The caller fetches the tiles (`tilesForLeg` says which) and passes them in;
 * nothing here does any I/O. Elevation is not in the tiles, so a leg found
 * here has a distance and no climb.
 */

import { haversineDistance } from './distance';
import type { TileLines, TileProperty } from './vector-tile-lines';

/** The basemap layer the lines are in. */
export const PATH_LAYER = 'roads';

export interface TileId {
  z: number;
  x: number;
  y: number;
}

export interface PathTile extends TileId {
  data: TileLines;
}

export interface PathPoint {
  lat: number;
  lon: number;
}

/** A place on the network: the nearest point on a path to somewhere asked about. */
export interface PathSnap extends PathPoint {
  /** How far it is from the place asked about, in metres. */
  offsetM: number;
}

export interface PathRoute {
  start: PathSnap;
  end: PathSnap;
  /** The line from `start` to `end`, both included. */
  points: PathPoint[];
  distanceKm: number;
}

export type PathFailure =
  /** No path within reach of the start, or of the end. */
  | 'no-path-at-start'
  | 'no-path-at-end'
  /** Paths at both, but nothing in the tiles joins them. */
  | 'not-connected';

export type PathRouteResult = { ok: true; route: PathRoute } | { ok: false; reason: PathFailure };

// --- Which tiles --------------------------------------------------------------

/** Every path is in the deepest tiles; the level above leaves out steps, pavements and crossings. */
const DETAIL_ZOOM = 15;
const WIDE_ZOOM = 14;
const MAX_DETAIL_TILES = 36;
const MAX_WIDE_TILES = 64;
const METRES_PER_DEGREE = 111_320;

function tileX(lon: number, n: number): number {
  return ((lon + 180) / 360) * n;
}

function tileY(lat: number, n: number): number {
  const rad = (Math.max(-85, Math.min(85, lat)) * Math.PI) / 180;
  return ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
}

function tilesInBox(points: readonly PathPoint[], marginM: number, z: number, max: number): TileId[] | null {
  const n = 2 ** z;
  const lats = points.map(p => p.lat);
  const lons = points.map(p => p.lon);
  const dLat = marginM / METRES_PER_DEGREE;
  const dLon = dLat / Math.max(0.05, Math.cos((lats[0] * Math.PI) / 180));
  const clamp = (v: number) => Math.max(0, Math.min(n - 1, Math.floor(v)));
  const x0 = clamp(tileX(Math.min(...lons) - dLon, n));
  const x1 = clamp(tileX(Math.max(...lons) + dLon, n));
  const y0 = clamp(tileY(Math.max(...lats) + dLat, n));
  const y1 = clamp(tileY(Math.min(...lats) - dLat, n));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > max) return null;
  const tiles: TileId[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ z, x, y });
  return tiles;
}

/**
 * The tiles to look for a leg in, as successively wider areas: most legs are
 * found in the first, and a path that swings well out of the way in the next.
 * Empty when the two places are too far apart to route on a phone.
 */
export function tilesForLeg(from: PathPoint, to: PathPoint): TileId[][] {
  const apartM = haversineDistance(from.lat, from.lon, to.lat, to.lon);
  const areas: TileId[][] = [];
  for (const marginM of [400 + apartM * 0.3, 1500 + apartM]) {
    const tiles =
      tilesInBox([from, to], marginM, DETAIL_ZOOM, MAX_DETAIL_TILES) ??
      tilesInBox([from, to], marginM, WIDE_ZOOM, MAX_WIDE_TILES);
    if (tiles) areas.push(tiles);
  }
  return areas;
}

/** The tiles that hold every path within `radiusM` of a place. */
export function tilesAround(place: PathPoint, radiusM: number): TileId[] {
  return tilesInBox([place], radiusM, DETAIL_ZOOM, MAX_DETAIL_TILES) ?? [];
}

// --- Which lines --------------------------------------------------------------

/**
 * How a metre along a line counts against a metre of path when choosing
 * between ways round: a mild preference for paths over roads, and private ways
 * only when there is no reasonable other. The distance reported is the real one.
 * Null for a line nobody walks (rail, ferries, cable cars, motorways).
 */
export function walkingCost(properties: Record<string, TileProperty>): number | null {
  const { kind, kind_detail: detail, access } = properties;
  let cost: number;
  if (kind === 'path') cost = 1;
  else if (kind === 'minor_road' || detail === 'living_street') cost = 1.1;
  else if (kind === 'major_road') cost = 1.4;
  else return null;
  return access === 'private' || access === 'no' ? cost * 3 : cost;
}

// --- The network --------------------------------------------------------------

/**
 * Above the deepest tiles, a dead end this close to another line meets it. A
 * flight of steps is a line of its own there and missing here, so a track with
 * steps in it would otherwise stop at every one.
 */
const JOIN_DEAD_END_M = 20;
/** A line's end this close to another line meets it. */
const JOIN_END_M = 3;
/** Any other vertex has to be on the line, give or take the tiles' rounding. */
const JOIN_VERTEX_UNITS = 1.5;
/** Side of an index cell, in tile units (about 40 m at the detail zoom). */
const CELL = 128;

interface Segment {
  a: number;
  b: number;
  /** Which of the tiles' lines it is part of. */
  line: number;
  cost: number;
  /** On a bridge or in a tunnel: others do not meet it part-way. */
  separated: boolean;
}

interface Edge {
  a: number;
  b: number;
  /** Length in tile units, before `cost`. */
  length: number;
  cost: number;
}

export class PathNetwork {
  private readonly xs: number[] = [];
  private readonly ys: number[] = [];
  private readonly edges: Edge[] = [];
  /** Node → its edges, as indices into `edges`. */
  private readonly edgesAt: number[][] = [];
  /** Node → a label shared by every node it is connected to. */
  private readonly component: number[] = [];
  private readonly worldSize: number;
  private readonly originX: number;
  private readonly originY: number;
  private readonly metresPerUnit: number;

  /** `tiles` must all be of one zoom, with no tile twice. */
  constructor(tiles: readonly PathTile[]) {
    const first = tiles[0];
    const extent = tiles.find(t => t.data.lines.length > 0)?.data.extent ?? 4096;
    const n = 2 ** (first?.z ?? 0);
    this.worldSize = n * extent;
    this.originX = Math.min(...tiles.map(t => t.x), n) * extent;
    this.originY = Math.min(...tiles.map(t => t.y), n) * extent;
    const midLat = this.toPoint(0, ((first?.y ?? 0) + 0.5) * extent - this.originY).lat;
    this.metresPerUnit = (40_075_016.686 * Math.cos((midLat * Math.PI) / 180)) / this.worldSize;

    const segments: Segment[] = [];
    const shared = new Map<number, number>();
    const ends = new Set<number>();
    for (const tile of tiles) {
      const dx = tile.x * extent - this.originX;
      const dy = tile.y * extent - this.originY;
      for (const line of tile.data.lines) {
        const cost = walkingCost(line.properties);
        if (cost === null) continue;
        const separated = line.properties.is_bridge === true || line.properties.is_tunnel === true;
        for (const piece of clipToTile(line.coords, extent)) {
          this.addLine(piece, dx, dy, cost, separated, segments, shared, ends);
        }
      }
    }
    this.join(segments, new Set(shared.values()), ends, (first?.z ?? 0) < DETAIL_ZOOM);
    this.labelComponents();
  }

  /** Whether there is anything to walk on. */
  get isEmpty(): boolean {
    return this.edges.length === 0;
  }

  private toPoint(x: number, y: number): PathPoint {
    const lon = ((x + this.originX) / this.worldSize) * 360 - 180;
    const merc = Math.PI * (1 - (2 * (y + this.originY)) / this.worldSize);
    return { lat: (Math.atan(Math.sinh(merc)) * 180) / Math.PI, lon };
  }

  private toLocal(p: PathPoint): { x: number; y: number } {
    return {
      x: tileX(p.lon, this.worldSize) - this.originX,
      y: tileY(p.lat, this.worldSize) - this.originY,
    };
  }

  private addNode(x: number, y: number): number {
    this.xs.push(x);
    this.ys.push(y);
    this.edgesAt.push([]);
    return this.xs.length - 1;
  }

  private addEdge(a: number, b: number, cost: number): void {
    if (a === b) return;
    const length = Math.hypot(this.xs[a] - this.xs[b], this.ys[a] - this.ys[b]);
    this.edges.push({ a, b, length, cost });
    this.edgesAt[a].push(this.edges.length - 1);
    this.edgesAt[b].push(this.edges.length - 1);
  }

  private addLine(
    coords: readonly number[],
    dx: number,
    dy: number,
    cost: number,
    separated: boolean,
    segments: Segment[],
    shared: Map<number, number>,
    ends: Set<number>
  ): void {
    const count = coords.length / 2;
    const line = segments.length; // the index of its first segment, so its own
    let previous = -1;
    for (let i = 0; i < count; i++) {
      const x = Math.round(coords[2 * i] + dx);
      const y = Math.round(coords[2 * i + 1] + dy);
      const isEnd = i === 0 || i === count - 1;
      let node: number;
      if (separated && !isEnd) {
        // Part-way along a bridge: nothing else is at this vertex.
        node = this.addNode(x, y);
      } else {
        const key = y * 0x1000000 + x;
        const known = shared.get(key);
        node = known ?? this.addNode(x, y);
        if (known === undefined) shared.set(key, node);
        if (isEnd) ends.add(node);
      }
      if (previous >= 0 && previous !== node) segments.push({ a: previous, b: node, line, cost, separated });
      previous = node;
    }
  }

  /** Meet lines where they touch or cross, and turn the segments into edges. */
  private join(
    segments: readonly Segment[],
    shared: ReadonlySet<number>,
    ends: ReadonlySet<number>,
    stepsMissing: boolean
  ): void {
    const { xs, ys } = this;
    const cells = new Map<number, number[]>();
    const cellKey = (cx: number, cy: number) => (cy + 1) * 0x100000 + cx + 1;
    segments.forEach((s, index) => {
      forEachCell(xs[s.a], ys[s.a], xs[s.b], ys[s.b], (cx, cy) => {
        const key = cellKey(cx, cy);
        const cell = cells.get(key);
        if (cell) cell.push(index);
        else cells.set(key, [index]);
      });
    });

    /** Segment → the nodes that split it, by position along it. */
    const splits = new Map<number, { t: number; node: number }[]>();
    const split = (index: number, t: number, node: number) => {
      const list = splits.get(index);
      if (list) list.push({ t, node });
      else splits.set(index, [{ t, node }]);
    };

    /** The segments within `reach` of a node, other than its own. */
    const near = (node: number, reach: number) => {
      const x = xs[node];
      const y = ys[node];
      const found = new Map<number, ReturnType<typeof nearestOnSegment>>();
      for (let cy = Math.floor((y - reach) / CELL); cy <= Math.floor((y + reach) / CELL); cy++) {
        for (let cx = Math.floor((x - reach) / CELL); cx <= Math.floor((x + reach) / CELL); cx++) {
          for (const index of cells.get(cellKey(cx, cy)) ?? []) {
            const s = segments[index];
            if (found.has(index) || s.a === node || s.b === node) continue;
            const at = nearestOnSegment(x, y, xs[s.a], ys[s.a], xs[s.b], ys[s.b]);
            if (at.distance <= reach) found.set(index, at);
          }
        }
      }
      return found;
    };

    /** How many lines each node is on or met by, to tell a dead end. */
    const meets = new Map<number, number>();
    const meet = (node: number) => meets.set(node, (meets.get(node) ?? 0) + 1);
    const lineOf = new Map<number, number>();
    for (const s of segments) {
      for (const node of [s.a, s.b]) {
        meet(node);
        lineOf.set(node, s.line);
      }
    }

    const joinEndUnits = JOIN_END_M / this.metresPerUnit;
    for (const node of shared) {
      const reach = ends.has(node) ? Math.max(joinEndUnits, JOIN_VERTEX_UNITS) : JOIN_VERTEX_UNITS;
      for (const [index, at] of near(node, reach)) {
        const s = segments[index];
        if (at.t > 0 && at.t < 1) {
          if (s.separated) continue;
          split(index, at.t, node);
        } else {
          const end = at.t <= 0 ? s.a : s.b;
          if (!shared.has(end)) continue;
          this.addEdge(node, end, s.cost);
          meet(end);
        }
        meet(node);
      }
    }

    if (stepsMissing) {
      const reach = JOIN_DEAD_END_M / this.metresPerUnit;
      for (const node of ends) {
        if (meets.get(node) !== 1) continue;
        let best: { index: number; t: number; x: number; y: number; distance: number } | null = null;
        for (const [index, at] of near(node, reach)) {
          const s = segments[index];
          // The line that ends here is no way on, nor is the middle of a bridge.
          if (s.line === lineOf.get(node)) continue;
          if (at.t > 0 && at.t < 1 ? s.separated : !shared.has(at.t <= 0 ? s.a : s.b)) continue;
          if (!best || at.distance < best.distance) best = { index, ...at };
        }
        if (!best) continue;
        const s = segments[best.index];
        let onto = best.t <= 0 ? s.a : s.b;
        if (best.t > 0 && best.t < 1) {
          onto = this.addNode(best.x, best.y);
          split(best.index, best.t, onto);
        }
        this.addEdge(node, onto, 1);
      }
    }

    const crossed = new Set<number>();
    for (const cell of cells.values()) {
      for (let i = 0; i < cell.length; i++) {
        const p = segments[cell[i]];
        if (p.separated) continue;
        for (let j = i + 1; j < cell.length; j++) {
          const q = segments[cell[j]];
          if (q.separated || p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b) continue;
          const at = crossing(xs, ys, p, q);
          if (!at) continue;
          // Two segments can share several cells.
          const pair = Math.min(cell[i], cell[j]) * segments.length + Math.max(cell[i], cell[j]);
          if (crossed.has(pair)) continue;
          crossed.add(pair);
          const node = this.addNode(at.x, at.y);
          split(cell[i], at.t, node);
          split(cell[j], at.u, node);
        }
      }
    }

    segments.forEach((s, index) => {
      let previous = s.a;
      for (const { node } of (splits.get(index) ?? []).sort((m, n) => m.t - n.t)) {
        this.addEdge(previous, node, s.cost);
        previous = node;
      }
      this.addEdge(previous, s.b, s.cost);
    });
  }

  private labelComponents(): void {
    let label = 0;
    for (let start = 0; start < this.xs.length; start++) {
      if (this.component[start] !== undefined) continue;
      this.component[start] = label;
      const stack = [start];
      while (stack.length > 0) {
        const node = stack.pop() as number;
        for (const e of this.edgesAt[node]) {
          const next = this.otherEnd(e, node);
          if (this.component[next] !== undefined) continue;
          this.component[next] = label;
          stack.push(next);
        }
      }
      label++;
    }
  }

  private otherEnd(edge: number, node: number): number {
    const { a, b } = this.edges[edge];
    return a === node ? b : a;
  }

  /** The nearest place on each connected piece of the network, within `maxM`. */
  private candidates(place: PathPoint, maxM: number): Map<number, Candidate> {
    const { x, y } = this.toLocal(place);
    const max = maxM / this.metresPerUnit;
    const best = new Map<number, Candidate>();
    this.edges.forEach((e, index) => {
      const near = nearestOnSegment(x, y, this.xs[e.a], this.ys[e.a], this.xs[e.b], this.ys[e.b]);
      if (near.distance > max) return;
      const component = this.component[e.a];
      const known = best.get(component);
      if (known && known.distance <= near.distance) return;
      best.set(component, { edge: index, t: near.t, x: near.x, y: near.y, distance: near.distance });
    });
    return best;
  }

  private toSnap(place: PathPoint, c: Candidate): PathSnap {
    const p = this.toPoint(c.x, c.y);
    return { ...p, offsetM: haversineDistance(place.lat, place.lon, p.lat, p.lon) };
  }

  /** The nearest point on any path within `maxM` of a place, or null. */
  nearest(place: PathPoint, maxM: number): PathSnap | null {
    let best: Candidate | null = null;
    for (const c of this.candidates(place, maxM).values()) {
      if (!best || c.distance < best.distance) best = c;
    }
    return best && this.toSnap(place, best);
  }

  /** The way along paths between the points nearest `from` and `to`. */
  route(from: PathPoint, to: PathPoint, maxSnapM: number): PathRouteResult {
    const starts = this.candidates(from, maxSnapM);
    if (starts.size === 0) return { ok: false, reason: 'no-path-at-start' };
    const ends = this.candidates(to, maxSnapM);
    if (ends.size === 0) return { ok: false, reason: 'no-path-at-end' };

    // The nearest path to a tap can be a stub that joins nothing in the tiles:
    // take the connected pair that is nearest to both places together.
    let pair: { start: Candidate; end: Candidate } | null = null;
    for (const [component, start] of starts) {
      const end = ends.get(component);
      if (!end) continue;
      if (!pair || start.distance + end.distance < pair.start.distance + pair.end.distance) {
        pair = { start, end };
      }
    }
    if (!pair) return { ok: false, reason: 'not-connected' };

    const nodes = this.shortest(pair.start, pair.end);
    if (!nodes) return { ok: false, reason: 'not-connected' };
    const points = [
      this.toPoint(pair.start.x, pair.start.y),
      ...nodes.map(node => this.toPoint(this.xs[node], this.ys[node])),
      this.toPoint(pair.end.x, pair.end.y),
    ].filter((p, i, all) => i === 0 || p.lat !== all[i - 1].lat || p.lon !== all[i - 1].lon);
    let metres = 0;
    for (let i = 1; i < points.length; i++) {
      metres += haversineDistance(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
    }
    return {
      ok: true,
      route: {
        start: this.toSnap(from, pair.start),
        end: this.toSnap(to, pair.end),
        points,
        distanceKm: metres / 1000,
      },
    };
  }

  /** A*: the nodes between two places on the network, or null when none join them. */
  private shortest(start: Candidate, end: Candidate): number[] | null {
    const cost = new Map<number, number>();
    const cameFrom = new Map<number, number>();
    const done = new Set<number>();
    const queue = new MinHeap();
    // No line costs less than its length, so the straight distance never overestimates.
    const ahead = (node: number) => Math.hypot(this.xs[node] - end.x, this.ys[node] - end.y);
    const reach = (node: number, total: number, from: number) => {
      if (total >= (cost.get(node) ?? Infinity)) return;
      cost.set(node, total);
      cameFrom.set(node, from);
      queue.push(node, total + ahead(node));
    };

    const first = this.edges[start.edge];
    const last = this.edges[end.edge];
    let best = start.edge === end.edge ? Math.abs(start.t - end.t) * first.length * first.cost : Infinity;
    let bestNode = -1;
    reach(first.a, start.t * first.length * first.cost, -1);
    reach(first.b, (1 - start.t) * first.length * first.cost, -1);

    for (let top = queue.pop(); top; top = queue.pop()) {
      if (top.priority >= best) break;
      const node = top.item;
      if (done.has(node)) continue;
      done.add(node);
      const here = cost.get(node) as number;
      for (const [endNode, part] of [
        [last.a, end.t],
        [last.b, 1 - end.t],
      ]) {
        const total = here + part * last.length * last.cost;
        if (node === endNode && total < best) {
          best = total;
          bestNode = node;
        }
      }
      for (const e of this.edgesAt[node]) {
        const edge = this.edges[e];
        reach(this.otherEnd(e, node), here + edge.length * edge.cost, node);
      }
    }

    if (best === Infinity) return null;
    const nodes: number[] = [];
    for (let node = bestNode; node >= 0; node = cameFrom.get(node) as number) nodes.push(node);
    return nodes.reverse();
  }
}

interface Candidate {
  edge: number;
  t: number;
  x: number;
  y: number;
  /** From the place asked about, in tile units. */
  distance: number;
}

function nearestOnSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSq)) : 0;
  const nx = ax + t * dx;
  const ny = ay + t * dy;
  return { t, x: nx, y: ny, distance: Math.hypot(x - nx, y - ny) };
}

/** Where two segments cross part-way along both, or null. */
function crossing(xs: readonly number[], ys: readonly number[], p: Segment, q: Segment) {
  const px = xs[p.a];
  const py = ys[p.a];
  const rx = xs[p.b] - px;
  const ry = ys[p.b] - py;
  const sx = xs[q.b] - xs[q.a];
  const sy = ys[q.b] - ys[q.a];
  const denominator = rx * sy - ry * sx;
  if (denominator === 0) return null;
  const ox = xs[q.a] - px;
  const oy = ys[q.a] - py;
  const t = (ox * sy - oy * sx) / denominator;
  const u = (ox * ry - oy * rx) / denominator;
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null;
  return { t, u, x: px + t * rx, y: py + t * ry };
}

/** Every index cell a segment may pass through: per row of cells, the columns it spans there. */
function forEachCell(ax: number, ay: number, bx: number, by: number, visit: (cx: number, cy: number) => void): void {
  const [x0, y0, x1, y1] = ay <= by ? [ax, ay, bx, by] : [bx, by, ax, ay];
  const slope = y1 > y0 ? (x1 - x0) / (y1 - y0) : 0;
  for (let cy = Math.floor(y0 / CELL); cy <= Math.floor(y1 / CELL); cy++) {
    const from = y1 > y0 ? x0 + slope * (Math.max(y0, cy * CELL) - y0) : x0;
    const to = y1 > y0 ? x0 + slope * (Math.min(y1, (cy + 1) * CELL) - y0) : x1;
    for (let cx = Math.floor(Math.min(from, to) / CELL); cx <= Math.floor(Math.max(from, to) / CELL); cx++) {
      visit(cx, cy);
    }
  }
}

/** The parts of a line inside its own tile: the overlap past the edges is the neighbour's. */
function clipToTile(coords: readonly number[], extent: number): number[][] {
  const pieces: number[][] = [];
  let piece: number[] = [];
  const finish = () => {
    if (piece.length >= 4) pieces.push(piece);
    piece = [];
  };
  for (let i = 2; i < coords.length; i += 2) {
    const ax = coords[i - 2];
    const ay = coords[i - 1];
    const dx = coords[i] - ax;
    const dy = coords[i + 1] - ay;
    let t0 = 0;
    let t1 = 1;
    for (const [d, room] of [
      [-dx, ax],
      [dx, extent - ax],
      [-dy, ay],
      [dy, extent - ay],
    ]) {
      if (d === 0) {
        if (room < 0) t1 = -1;
      } else if (d < 0) t0 = Math.max(t0, room / d);
      else t1 = Math.min(t1, room / d);
    }
    if (t0 > t1) {
      finish();
      continue;
    }
    if (piece.length === 0) piece.push(ax + t0 * dx, ay + t0 * dy);
    piece.push(ax + t1 * dx, ay + t1 * dy);
    if (t1 < 1) finish();
  }
  finish();
  return pieces;
}

class MinHeap {
  private readonly heap: { item: number; priority: number }[] = [];

  push(item: number, priority: number): void {
    const { heap } = this;
    let i = heap.length;
    heap.push({ item, priority });
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].priority <= priority) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = { item, priority };
  }

  pop(): { item: number; priority: number } | undefined {
    const { heap } = this;
    const top = heap[0];
    const last = heap.pop();
    if (!last || heap.length === 0) return top;
    let i = 0;
    for (;;) {
      let child = 2 * i + 1;
      if (child >= heap.length) break;
      if (child + 1 < heap.length && heap[child + 1].priority < heap[child].priority) child++;
      if (heap[child].priority >= last.priority) break;
      heap[i] = heap[child];
      i = child;
    }
    heap[i] = last;
    return top;
  }
}
