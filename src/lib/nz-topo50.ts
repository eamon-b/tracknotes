/**
 * NZ Topo50, the map New Zealand trampers carry: 20 m contours, huts, tracks
 * and fords as Toitū Te Whenua LINZ surveys them. The website (Leaflet,
 * `src/web/trails/basemaps.ts`) and the app (MapLibre,
 * `mobile/src/services/online-style-service.ts`) both offer it as a background
 * map on a New Zealand trail, loaded from the LINZ Data Service tile service.
 *
 * Pure and platform-neutral: no DOM, no storage. Each platform keeps the
 * hiker's choice its own way (web `localStorage`, app settings store).
 */

/**
 * A LINZ Data Service (data.linz.govt.nz) API key. The tile service takes the
 * key in the URL, so it ships in every page and app build that draws Topo50
 * and is public, not a secret. It is the key the te-araroa-data map uses.
 * (LINZ Basemaps, basemaps.linz.govt.nz, is a different service with its own
 * key format; it rejects this key.)
 */
export const LINZ_DATA_SERVICE_KEY = '5516bfb8869b45e284a6a60b68e27eb3';

/** The LINZ Data Service layer "NZ Topo50 Maps" (CC BY 4.0). */
export const NZ_TOPO_50_LAYER = 50767;

/** The tile service's subdomains, `tiles-a` to `tiles-d`. */
export const NZ_TOPO_50_SUBDOMAINS = ['a', 'b', 'c', 'd'] as const;

/**
 * The Web Mercator tile URL for one subdomain. Leaflet passes its `{s}`
 * placeholder; MapLibre, which has none, lists the four subdomains.
 * 256 px PNG tiles, real cartography from z8 to z18.
 */
export function nzTopo50TileUrl(subdomain: string): string {
  return (
    `https://tiles-${subdomain}.data-cdn.linz.govt.nz/services;key=${encodeURIComponent(LINZ_DATA_SERVICE_KEY)}` +
    `/tiles/v4/layer=${NZ_TOPO_50_LAYER}/EPSG:3857/{z}/{x}/{y}.png`
  );
}

/** The layer's page on the LINZ Data Service, which the credit links to. */
export const NZ_TOPO_50_SOURCE_URL = 'https://data.linz.govt.nz/layer/50767-nz-topo50-maps/';

/** Plain-text credit, as CC BY 4.0 and LINZ's attribution guidance ask. */
export const NZ_TOPO_50_CREDIT = 'NZ Topo50 sourced from the LINZ Data Service, CC BY 4.0.';

interface LatLon {
  lat: number;
  lon: number;
}

/**
 * The North, South and Stewart Islands, with a margin, and well clear of
 * Australia and the Pacific islands to the north. It contains the Topo50
 * layer's extent (166.3–178.6° E, 34.0–47.5° S), so it also bounds the tiles a
 * map need ask for.
 */
export const NZ_BOUNDS = { minLat: -48, maxLat: -34, minLon: 166, maxLon: 179 } as const;

/**
 * Whether a trail is in New Zealand: a curated trail says so in `config.country`;
 * an import (no `country`) is when any of its displayed points falls inside
 * New Zealand's extent, which is as much as the Topo50 layer needs to be useful.
 * `config` is read loosely because the app's trail JSON types it as an index
 * signature, where `country` is `unknown`.
 */
export function isNewZealandTrail(trail: {
  config: object;
  track: { points: readonly LatLon[]; displayPoints?: readonly LatLon[] };
}): boolean {
  const { country } = trail.config as { country?: unknown };
  if (typeof country === 'string' && country) return country === 'NZ';
  const points = trail.track.displayPoints ?? trail.track.points;
  return points.some(
    p =>
      p.lat >= NZ_BOUNDS.minLat && p.lat <= NZ_BOUNDS.maxLat && p.lon >= NZ_BOUNDS.minLon && p.lon <= NZ_BOUNDS.maxLon
  );
}

// ---------------------------------------------------------------------------
// Offline section packs
// ---------------------------------------------------------------------------

/** An NZ Topo50 offline pack's section of a trail. */
export type NzTopo50Section = 'north' | 'south';

/** A lat/lon box, as `NZ_BOUNDS` is. */
export interface LatLonBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

/** One optional Topo50 offline pack of a trail, as the app offers it. */
export interface NzTopo50SectionPack {
  section: NzTopo50Section;
  /** Pack id: its directory on the tile host and on the phone (`nzTopo50PackId`). */
  packId: string;
  /** What the hiker reads ("North Island"). */
  name: string;
  /**
   * The island the section covers, with a margin: a box for a raster source's
   * `bounds`, so the app never asks the LINZ service for a section it already
   * has on the phone. The North and South Island boxes overlap around Cook
   * Strait; `nzIsland` says which island a point is on.
   */
  bounds: LatLonBounds;
  /** Size to quote before the pack's manifest has been read (bytes). */
  approxBytes: number;
}

/** The one file of a Topo50 pack (a raster mbtiles, PNG8 256 px tiles, z8–z15). */
export const NZ_TOPO_50_PACK_FILE = 'topo50.mbtiles';

/** The pack id of a trail's Topo50 section: `te_araroa.topo50-north`. */
export function nzTopo50PackId(trailId: string, section: NzTopo50Section): string {
  return `${trailId}.topo50-${section}`;
}

/** Whether a pack id names a Topo50 section pack (a raster pack). */
export function isNzTopo50PackId(packId: string): boolean {
  return /\.topo50-[a-z]+$/.test(packId);
}

const NORTH_ISLAND: Omit<NzTopo50SectionPack, 'packId'> = {
  section: 'north',
  name: 'North Island',
  bounds: { minLat: -41.7, maxLat: -34.3, minLon: 172.5, maxLon: 178.7 },
  approxBytes: 450_000_000,
};

const SOUTH_ISLAND: Omit<NzTopo50SectionPack, 'packId'> = {
  section: 'south',
  name: 'South Island',
  bounds: { minLat: -47.4, maxLat: -40.4, minLon: 166.3, maxLon: 174.5 },
  approxBytes: 450_000_000,
};

/**
 * Which trails have Topo50 section packs, and which. A constant until a second
 * NZ trail has them; the build script (`build:topo50 -- --section`) makes the
 * same sections.
 */
const SECTIONS_BY_TRAIL: Readonly<Record<string, readonly Omit<NzTopo50SectionPack, 'packId'>[]>> = {
  te_araroa: [NORTH_ISLAND, SOUTH_ISLAND],
};

/** A trail's Topo50 section packs, in walking order; empty for any other trail. */
export function nzTopo50Packs(trailId: string): NzTopo50SectionPack[] {
  const sections = Object.prototype.hasOwnProperty.call(SECTIONS_BY_TRAIL, trailId) ? SECTIONS_BY_TRAIL[trailId] : [];
  return sections.map(s => ({ ...s, packId: nzTopo50PackId(trailId, s.section) }));
}

/**
 * The island a point is on, or null outside New Zealand. North of 40.3° S is
 * the North Island and south of 42° S the South Island; between them a line
 * through Cook Strait from (174.3° E, 40.5° S) to (174.75° E, 41.7° S)
 * separates Wellington and Cape Palliser (east of it) from the Marlborough
 * Sounds, Ship Cove and Cape Campbell (west of it).
 */
export function nzIsland(lat: number, lon: number): NzTopo50Section | null {
  if (lat < NZ_BOUNDS.minLat || lat > NZ_BOUNDS.maxLat || lon < NZ_BOUNDS.minLon || lon > NZ_BOUNDS.maxLon) {
    return null;
  }
  if (lat > -40.3) return 'north';
  if (lat < -42) return 'south';
  const lineLon = 174.3 - 0.375 * (lat + 40.5);
  return lon > lineLon ? 'north' : 'south';
}
