/**
 * Bundled trail assets and their serialized shape.
 *
 * Keep this module free of service imports. The trail loader needs the bundled
 * JSON, and keeping the require() map isolated here avoids runtime import cycles
 * through other services. Read it through `trail-loader`, not directly.
 */

import type { TrackData, TrailPOI } from '@lib/trail-types';
import type { OffTrackSection } from '@lib/off-track';
import type { RecordedWater, WaterPointRecord } from '@lib/recorded-water';
import type { WaypointAccess } from '@lib/types';

/**
 * One bundled waypoint. The off-route fields come from the shared
 * {@link WaypointAccess}, so what the build writes and what the guide screens
 * read cannot drift: a town 22 km down a hitch is that shape everywhere.
 */
export interface TrailJsonWaypoint extends WaypointAccess {
  /** Stable per-waypoint id baked into bundled data (e.g. "w_766c3fd2"). */
  id?: string;
  name: string;
  lat: number;
  lon: number;
  type: string;
  description?: string;
  /** Water recorded at a hut or campsite (`@lib/recorded-water`). */
  recordedWater?: RecordedWater;
  waterRecord?: WaterPointRecord;
  elevation?: number;
  distance?: number;
  totalDistance?: number;
  ascent?: number;
  descent?: number;
  totalAscent?: number;
  totalDescent?: number;
}

/**
 * The serialized shape of a bundled trail JSON.
 *
 * `@lib/gpx-import` produces a `ProcessedTrail` (`@lib/trail-types`), which is
 * the exact same serialized shape with tighter waypoint/config types. The two
 * are kept structurally compatible rather than merged: `TrailJson`'s optional
 * waypoint fields and `[key: string]: unknown` escape hatch are what let the
 * guide screens (and their tests) build partial trails, so it stays the app's
 * read-side view while `ProcessedTrail` is the producer's write-side type.
 */
export interface TrailJson {
  config: {
    id: string;
    name: string;
    shortName: string;
    region: string;
    lengthKm: number;
    direction: { default: string; reversed: string };
    [key: string]: unknown;
  };
  waypoints: TrailJsonWaypoint[];
  /** Identical to the build pipeline's `TrackData` — shared, not re-declared. */
  track: TrackData;
  /**
   * OpenStreetMap points of interest, slimmed by the mobile build. Absent means
   * the trail was never enriched, which the POI surfaces read differently from
   * an empty array: no `pois` key, no POI control at all.
   */
  pois?: TrailPOI[];
  /**
   * Stretches of the main route with no formed or marked track
   * (`@lib/off-track`), in the trail's own km. Absent on most trails; read
   * through `readOffTrackSections`, which drops anything malformed.
   */
  offTrackSections?: OffTrackSection[];
  [key: string]: unknown;
}

/**
 * The bundled trails, as thunks. Metro still bundles every file (a `require()`
 * of a literal path), but a JSON module is only evaluated when first required,
 * so a trail's ~1 MB object is built the first time something reads that trail
 * rather than all 59 (30 MB) on the first import of this module. The trail list
 * needs none of them: it reads `index.json` (`trail-loader.listTrails`).
 */
const TRAIL_LOADERS: Record<string, () => TrailJson> = {
  aawt: () => require('../../assets/trails/aawt.json'),
  'hume-and-hovell': () => require('../../assets/trails/hume-and-hovell.json'),
  bibbulmun: () => require('../../assets/trails/bibbulmun.json'),
  cape_to_cape: () => require('../../assets/trails/cape_to_cape.json'),
  heysen: () => require('../../assets/trails/heysen.json'),
  larapinta: () => require('../../assets/trails/larapinta.json'),
  shikoku: () => require('../../assets/trails/shikoku.json'),
  cdt: () => require('../../assets/trails/cdt.json'),
  te_araroa: () => require('../../assets/trails/te_araroa.json'),
  overland: () => require('../../assets/trails/overland.json'),
  three_capes: () => require('../../assets/trails/three_capes.json'),
  three_passes: () => require('../../assets/trails/three_passes.json'),
  south_coast_track: () => require('../../assets/trails/south_coast_track.json'),
  great_north_walk: () => require('../../assets/trails/great_north_walk.json'),
  six_foot_track: () => require('../../assets/trails/six_foot_track.json'),
  royal_coast_track: () => require('../../assets/trails/royal_coast_track.json'),
  grampians_peaks: () => require('../../assets/trails/grampians_peaks.json'),
  great_ocean_walk: () => require('../../assets/trails/great_ocean_walk.json'),
  great_south_west_walk: () => require('../../assets/trails/great_south_west_walk.json'),
  kep_track: () => require('../../assets/trails/kep_track.json'),
  thorsborne: () => require('../../assets/trails/thorsborne.json'),
  kepler: () => require('../../assets/trails/kepler.json'),
  abel_tasman: () => require('../../assets/trails/abel_tasman.json'),
  aotea: () => require('../../assets/trails/aotea.json'),
  cape_brett: () => require('../../assets/trails/cape_brett.json'),
  copland: () => require('../../assets/trails/copland.json'),
  dusky: () => require('../../assets/trails/dusky.json'),
  george_sound: () => require('../../assets/trails/george_sound.json'),
  gillespie_pass: () => require('../../assets/trails/gillespie_pass.json'),
  goat_pass: () => require('../../assets/trails/goat_pass.json'),
  greenstone_caples: () => require('../../assets/trails/greenstone_caples.json'),
  harper_pass: () => require('../../assets/trails/harper_pass.json'),
  heaphy: () => require('../../assets/trails/heaphy.json'),
  holdsworth_jumbo: () => require('../../assets/trails/holdsworth_jumbo.json'),
  hollyford: () => require('../../assets/trails/hollyford.json'),
  hump_ridge: () => require('../../assets/trails/hump_ridge.json'),
  inland_pack_track: () => require('../../assets/trails/inland_pack_track.json'),
  milford: () => require('../../assets/trails/milford.json'),
  mt_somers: () => require('../../assets/trails/mt_somers.json'),
  nydia: () => require('../../assets/trails/nydia.json'),
  old_ghost_road: () => require('../../assets/trails/old_ghost_road.json'),
  paparoa: () => require('../../assets/trails/paparoa.json'),
  pouakai: () => require('../../assets/trails/pouakai.json'),
  queen_charlotte: () => require('../../assets/trails/queen_charlotte.json'),
  rakiura_nw_circuit: () => require('../../assets/trails/rakiura_nw_circuit.json'),
  rakiura_track: () => require('../../assets/trails/rakiura_track.json'),
  rees_cascade: () => require('../../assets/trails/rees_cascade.json'),
  round_the_mountain: () => require('../../assets/trails/round_the_mountain.json'),
  routeburn: () => require('../../assets/trails/routeburn.json'),
  st_james: () => require('../../assets/trails/st_james.json'),
  taranaki_around_the_mountain: () =>
    require('../../assets/trails/taranaki_around_the_mountain.json'),
  tararua_northern_crossing: () => require('../../assets/trails/tararua_northern_crossing.json'),
  tararua_southern_crossing: () => require('../../assets/trails/tararua_southern_crossing.json'),
  te_paki: () => require('../../assets/trails/te_paki.json'),
  tongariro_northern_circuit: () => require('../../assets/trails/tongariro_northern_circuit.json'),
  travers_sabine: () => require('../../assets/trails/travers_sabine.json'),
  waikaremoana: () => require('../../assets/trails/waikaremoana.json'),
  wangapeka: () => require('../../assets/trails/wangapeka.json'),
  whirinaki: () => require('../../assets/trails/whirinaki.json'),
};

const loaded = new Map<string, TrailJson>();

/** Whether this build bundles a trail with this id (without loading it). */
export function isBundledTrailId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(TRAIL_LOADERS, id);
}

/** Every bundled trail id, in bundle order (without loading any). */
export function bundledTrailIds(): string[] {
  return Object.keys(TRAIL_LOADERS);
}

/** A bundled trail's JSON, evaluated on first call and cached; null when not bundled. */
export function getBundledTrail(id: string): TrailJson | null {
  if (!isBundledTrailId(id)) return null;
  let trail = loaded.get(id);
  if (!trail) {
    trail = TRAIL_LOADERS[id]();
    loaded.set(id, trail);
  }
  return trail;
}
