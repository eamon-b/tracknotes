/**
 * Online Style Service
 *
 * Builds the online map's style: the Tracknotes basemap (`@lib/basemap-style`,
 * the same layers the web map and the offline packs draw) over live tiles —
 *
 * - `base`: the Protomaps basemap from the app's tile worker
 *   (`EXPO_PUBLIC_BASEMAP_TILE_URL`, `base` source, z0–15);
 * - `contour`: the world contours from the public contour worker
 *   (`EXPO_PUBLIC_CONTOUR_TILE_URL`, `world` source, z9–15);
 * - `canopy`: tree-canopy density from the app's tile worker (`canopy` source,
 *   z8–12);
 * - `dem`: Mapterhorn terrain for shaded relief.
 *
 * Light is the canopy topo, dark (`useTheme().isDark`) the night map: one layer
 * list, two palettes, so the two themes always draw the same things.
 *
 * Contours and canopy are optional, each gated on its worker's `/health`
 * reporting that source ok: an archive that is missing (canopy before it is
 * uploaded) or broken would otherwise have MapLibre request failing tiles on
 * every pan. Without them the map is still whole — no contour lines, and OSM
 * forest where the canopy greens would be.
 */

import {
  buildBasemapStyle,
  LIDAR_DEM,
  MAPTERHORN_DEM,
  ONLINE_FONTS,
  ONLINE_GLYPHS,
  type BasemapSources,
} from '@lib/basemap-style';
import { bushAreaFor, bushSource } from '@lib/bush-map';
import { DEA_GREEN_COVER_SOURCE } from '@lib/vegetation-cover';
import type { MapBasemap, MapTheme } from '../features/map/map-style';
import {
  CANOPY_MAX_ZOOM,
  CANOPY_MIN_ZOOM,
  CONTOUR_MIN_ZOOM,
  CORRIDOR_MAX_ZOOM,
} from './corridor-tiles';
import { topo50OnlineStyle } from './nz-topo50-style';

/**
 * The app's tile worker in production. A build without
 * `EXPO_PUBLIC_BASEMAP_TILE_URL` still gets a basemap from here: the online map
 * has no other one since OpenFreeMap Liberty was retired.
 */
export const DEFAULT_BASEMAP_TILE_URL = 'https://tiles.tracknotes.info';

/** Where the website serves the bush map's tiles (`public/data/bush`). */
const BUSH_TILES_URL = 'https://tracknotes.info/data/bush';

const HEALTH_TIMEOUT_MS = 2500;

/**
 * The contour worker's tileset (contours/worker SOURCES): the Copernicus
 * GLO-30 world archive, Australia included. The old `contours` path, which
 * builds before #228 request for Australian trails, is now an alias of it.
 */
const CONTOUR_SOURCE = 'world';
/** The app tile worker's sources. */
const BASE_SOURCE = 'base';
const CANOPY_SOURCE = 'canopy';

const trimSlash = (url: string) => url.replace(/\/$/, '');

export function getBasemapTileUrl(): string {
  return trimSlash(process.env.EXPO_PUBLIC_BASEMAP_TILE_URL || DEFAULT_BASEMAP_TILE_URL);
}

function getContourTileUrl(): string | undefined {
  const url = process.env.EXPO_PUBLIC_CONTOUR_TILE_URL;
  return url ? trimSlash(url) : undefined;
}

/**
 * Whether a tile worker's `/health` reports `source` ok. Never throws: an
 * unreachable worker, a timeout, a malformed body or a source the worker does
 * not list all answer false.
 */
async function isSourceHealthy(tileUrl: string, source: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);

  try {
    const response = await fetch(`${tileUrl}/health`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    // The top-level `ok` (and the 200/503 status) describes the worker's
    // default archive only; each source's own health is under `sources`. So a
    // 503 still carries a usable body.
    if (!response.ok && response.status !== 503) return false;

    const body = (await response.json()) as {
      sources?: Record<string, { ok?: boolean } | undefined>;
    };
    return body.sources?.[source]?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function vectorSource(tileUrl: string, source: string, minzoom: number, maxzoom: number) {
  return {
    type: 'vector',
    tiles: [`${tileUrl}/${source}/{z}/{x}/{y}.pbf`],
    minzoom,
    maxzoom,
  };
}

/**
 * Resolve the complete online style in JavaScript before mounting MapLibre.
 * Passing a URL first and replacing it with a style object later forces a
 * native style reload while the map is live, which can terminate the native
 * renderer on some devices.
 *
 * `theme` picks the palette: canopy topo when light, night when dark.
 *
 * `basemap` `'nz-topo50'` returns the NZ Topo50 style instead (see
 * services/nz-topo50-style): the Tracknotes basemap's background and glyphs,
 * the Topo50 raster, and no contours or canopy, so neither worker's health is
 * asked about at all.
 *
 * `'relief'` and `'vegetation'` are the basemap's own views: terrain at LiDAR
 * detail in place of the land cover, with the vegetation raster over it for
 * the second. `'bush'` draws the LiDAR bush map of `trailId`'s area. None draws
 * canopy, so its health is not asked about.
 */
export async function getOnlineMapStyle(
  theme: MapTheme = 'light',
  basemap: MapBasemap = 'default',
  trailId?: string,
): Promise<object> {
  const basemapTileUrl = getBasemapTileUrl();
  if (basemap === 'nz-topo50') {
    const base = buildBasemapStyle({
      theme,
      sources: { base: vectorSource(basemapTileUrl, BASE_SOURCE, 0, CORRIDOR_MAX_ZOOM) },
      glyphs: ONLINE_GLYPHS,
      fonts: ONLINE_FONTS,
    });
    return topo50OnlineStyle(base as unknown as Parameters<typeof topo50OnlineStyle>[0], theme);
  }

  const view = basemap === 'default' ? 'topo' : basemap;
  const contourTileUrl = getContourTileUrl();
  if (!contourTileUrl) {
    console.warn(
      'Contours disabled: EXPO_PUBLIC_CONTOUR_TILE_URL is not set. ' +
        'Set it in mobile/.env.local (see mobile/CLAUDE.md "Environment variables") and restart Metro.',
    );
  }

  const [contoursHealthy, canopyHealthy] = await Promise.all([
    contourTileUrl ? isSourceHealthy(contourTileUrl, CONTOUR_SOURCE) : Promise.resolve(false),
    view === 'topo' ? isSourceHealthy(basemapTileUrl, CANOPY_SOURCE) : Promise.resolve(false),
  ]);

  if (contourTileUrl && !contoursHealthy) {
    console.warn(
      `Contours disabled: health check failed for ${contourTileUrl} (${CONTOUR_SOURCE})`,
    );
  }

  const sources: BasemapSources = {
    base: vectorSource(basemapTileUrl, BASE_SOURCE, 0, CORRIDOR_MAX_ZOOM),
    dem: view === 'topo' ? MAPTERHORN_DEM : LIDAR_DEM,
  };
  if (view === 'vegetation') sources.vegetation = DEA_GREEN_COVER_SOURCE;
  const bushArea = view === 'bush' ? bushAreaFor(trailId) : undefined;
  if (bushArea) sources.bush = bushSource(bushArea, BUSH_TILES_URL);
  if (contourTileUrl && contoursHealthy) {
    sources.contour = vectorSource(
      contourTileUrl,
      CONTOUR_SOURCE,
      CONTOUR_MIN_ZOOM,
      CORRIDOR_MAX_ZOOM,
    );
  }
  // No warning without canopy: until its archive is uploaded that is the
  // expected state, and the map draws OSM forest instead.
  if (canopyHealthy) {
    sources.canopy = vectorSource(basemapTileUrl, CANOPY_SOURCE, CANOPY_MIN_ZOOM, CANOPY_MAX_ZOOM);
  }

  return buildBasemapStyle({ theme, view, sources, glyphs: ONLINE_GLYPHS, fonts: ONLINE_FONTS });
}
