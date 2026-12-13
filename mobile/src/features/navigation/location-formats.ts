/**
 * One position written every way a hiker might need to read it out: decimal
 * degrees, degrees-minutes-seconds, the local grid reference, and a Plus Code.
 *
 * The grid follows the country the position is in (`@lib/region-detect`
 * `regionAt`, offline): NZTM2000 in New Zealand — what Topo50 maps and NZ
 * search and rescue use — MGA2020 in Australia, UTM anywhere else. All of it
 * is computed on the phone (`@lib/transverse-mercator`, `@lib/plus-codes`)
 * and works offline.
 */

import { regionAt } from '@lib/region-detect';
import { encodePlusCode } from '@lib/plus-codes';
import { toMga2020, toNztm2000, toUtm, type GridRef } from '@lib/transverse-mercator';

export interface LocationFormats {
  /** "-41.28650, 174.77620" — five decimals is about a metre. */
  decimal: string;
  /** "41°17′11.4″S 174°46′34.3″E" */
  dms: string;
  /** The local grid, or null where none applies (beyond UTM's latitudes). */
  grid: GridRef | null;
  /** "4VCPPQGP+Q9" */
  plusCode: string;
}

/** One axis in degrees, minutes and seconds (tenths), with its hemisphere letter. */
export function toDms(deg: number, positive: string, negative: string): string {
  const hemi = deg < 0 ? negative : positive;
  // Work in tenths of a second so rounding carries into minutes and degrees
  // (59.96″ becomes the next minute, never "60.0″").
  const tenths = Math.round(Math.abs(deg) * 36000);
  const d = Math.floor(tenths / 36000);
  const m = Math.floor((tenths % 36000) / 600);
  const s = (tenths % 600) / 10;
  return `${d}°${String(m).padStart(2, '0')}′${s.toFixed(1).padStart(4, '0')}″${hemi}`;
}

export function formatDms(lat: number, lon: number): string {
  return `${toDms(lat, 'N', 'S')} ${toDms(lon, 'E', 'W')}`;
}

export function formatDecimal(lat: number, lon: number): string {
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

/** Whether a position is in Australia (offline), for the Emergency+ pointer. */
export function isInAustralia(lat: number, lon: number): boolean {
  return regionAt(lat, lon)?.country === 'AU';
}

/** The grid reference a hiker here would be asked for. */
export function localGrid(lat: number, lon: number): GridRef | null {
  const country = regionAt(lat, lon)?.country;
  if (country === 'NZ') return toNztm2000(lat, lon);
  if (country === 'AU') return toMga2020(lat, lon);
  return toUtm(lat, lon);
}

export function locationFormats(lat: number, lon: number): LocationFormats {
  return {
    decimal: formatDecimal(lat, lon),
    dms: formatDms(lat, lon),
    grid: localGrid(lat, lon),
    plusCode: encodePlusCode(lat, lon),
  };
}

/** Every format as plain text, for "Copy all" and the share sheet. */
export function locationShareText(f: LocationFormats): string {
  const lines = [f.decimal, f.dms];
  if (f.grid) lines.push(f.grid.text);
  lines.push(`Plus Code ${f.plusCode}`);
  return lines.join('\n');
}
