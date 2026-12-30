/**
 * The arithmetic of the list's profile strip: which row a finger is over, which
 * rows get a tick, and what the band of rows on screen covers. React- and
 * Skia-free, so it is all unit-tested; `ListProfileStrip` draws it.
 */

import { kmToX, xToKm, type KmWindow, type PlotLayout } from '../elevation/geometry';
import {
  categoryToken,
  poiColorToken,
  type WaypointColorToken,
} from '../elevation/waypoint-category';
import type { ListRow } from './list-rows';

/** Km under a pixel, held to the trail: a finger past either end reads that end. */
export function stripKmAt(x: number, totalKm: number, layout: PlotLayout): number {
  const km = xToKm(x, { startKm: 0, endKm: totalKm }, layout);
  return Math.max(0, Math.min(totalKm, km));
}

/** Pixel of a km, held to the plot. */
export function stripXAt(km: number, totalKm: number, layout: PlotLayout): number {
  const x = kmToX(km, { startKm: 0, endKm: totalKm }, layout);
  return Math.max(layout.left, Math.min(layout.left + layout.chartWidth, x));
}

/**
 * Index of the row nearest a km, -1 for none. Rows at one km count as the first
 * of them, so scrolling there shows them all.
 */
export function nearestRowIndex(rows: readonly { km: number }[], km: number): number {
  if (rows.length === 0) return -1;
  const firstAtOrAfter = (target: number) => {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[mid].km < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const after = firstAtOrAfter(km);
  if (after === 0) return 0;
  const before = rows[after - 1].km;
  if (after < rows.length && rows[after].km - km < km - before) return after;
  return firstAtOrAfter(before);
}

/** The km the rows span; null for none. `rows` are in km order. */
export function rowsRange(rows: readonly { km: number }[]): KmWindow | null {
  return rows.length === 0 ? null : { startKm: rows[0].km, endKm: rows[rows.length - 1].km };
}

/**
 * The row a screen reader's step goes to, from the first and last row on
 * screen: the last becomes the next first, and the other way back, so no row is
 * stepped over.
 */
export function stepRowIndex(first: number, last: number, count: number, step: 1 | -1): number {
  const page = Math.max(1, last - first);
  return Math.max(0, Math.min(count - 1, first + step * page));
}

/** A tick under the silhouette, coloured by its place's family. */
export interface StripTick {
  x: number;
  token: WaypointColorToken;
}

/**
 * One tick per `slotPx` of strip, so 700 waypoints do not merge into a solid
 * bar. Where several rows share a slot, a waypoint goes before an OSM place,
 * then the family with fewest rows in the list wins: the one town must not
 * disappear under the thirty creeks around it.
 */
export function stripTicks(
  rows: readonly ListRow[],
  totalKm: number,
  layout: PlotLayout,
  slotPx: number,
): StripTick[] {
  if (!(totalKm > 0) || !(layout.chartWidth > 0)) return [];
  const tokenOf = (row: ListRow) =>
    row.kind === 'poi' ? poiColorToken(row.poi.category) : categoryToken(row.waypoint.type);
  const counts = new Map<WaypointColorToken, number>();
  for (const row of rows) counts.set(tokenOf(row), (counts.get(tokenOf(row)) ?? 0) + 1);

  const slots = new Map<number, { row: ListRow; token: WaypointColorToken }>();
  for (const row of rows) {
    const token = tokenOf(row);
    const slot = Math.floor((stripXAt(row.km, totalKm, layout) - layout.left) / slotPx);
    const held = slots.get(slot);
    const wins =
      !held ||
      (held.row.kind === row.kind
        ? counts.get(token)! < counts.get(held.token)!
        : held.row.kind === 'poi');
    if (wins) slots.set(slot, { row, token });
  }
  return [...slots.values()].map(({ row, token }) => ({
    x: stripXAt(row.km, totalKm, layout),
    token,
  }));
}
