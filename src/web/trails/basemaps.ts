/**
 * The background map the trail and plan pages draw on.
 *
 * Everywhere it is OpenTopoMap. A New Zealand trail also offers NZ Topo50,
 * the map New Zealand trampers carry: 20 m contours, huts, tracks and fords as
 * Toitū Te Whenua LINZ surveys them, served by LINZ Basemaps. The hiker picks
 * one in the layers control; the choice is remembered in this browser.
 * OpenTopoMap stays the default.
 */

import type * as Leaflet from 'leaflet';

/**
 * A LINZ Basemaps API key. Basemaps keys are made for browser use and ship in
 * every page that draws one, so this is public, not a secret
 * (https://basemaps.linz.govt.nz/). It is the key the te-araroa-data map uses.
 */
export const LINZ_BASEMAPS_KEY = '5516bfb8869b45e284a6a60b68e27eb3';

export const OPEN_TOPO_MAP = 'OpenTopoMap';
export const NZ_TOPO_50 = 'NZ Topo50 (LINZ)';

/** localStorage key of the base layer the hiker last picked on an NZ trail. */
export const NZ_BASE_LAYER_KEY = 'tracknotes:nz-base-layer';

interface LatLon {
  lat: number;
  lon: number;
}

/**
 * The North, South and Stewart Islands, with a margin, and well clear of
 * Australia and the Pacific islands to the north. Used only for trails that
 * carry no `country` (imports).
 */
const NZ_BOUNDS = { minLat: -48, maxLat: -34, minLon: 166, maxLon: 179 };

/**
 * Whether a trail is in New Zealand: a curated trail says so in `config.country`;
 * an import (no `country`) is when any of its displayed points falls inside
 * New Zealand's extent, which is as much as the Topo50 layer needs to be useful.
 */
export function isNewZealandTrail(trail: {
  config: { country?: string };
  track: { points: LatLon[]; displayPoints?: LatLon[] };
}): boolean {
  if (trail.config.country) return trail.config.country === 'NZ';
  const points = trail.track.displayPoints ?? trail.track.points;
  return points.some(
    p =>
      p.lat >= NZ_BOUNDS.minLat && p.lat <= NZ_BOUNDS.maxLat && p.lon >= NZ_BOUNDS.minLon && p.lon <= NZ_BOUNDS.maxLon
  );
}

function storageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage disabled: the choice holds for this page only
  }
}

/**
 * Add the background map to `map`. On a New Zealand trail this is a choice
 * of OpenTopoMap and NZ Topo50 with a layers control, starting on the one the
 * hiker last picked; anywhere else it is OpenTopoMap alone, with no control.
 */
export function addBaseLayers(lf: typeof Leaflet, map: Leaflet.Map, opts: { newZealand: boolean }): void {
  const openTopo = lf.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | Map style: &copy; OpenTopoMap',
  });
  if (!opts.newZealand) {
    openTopo.addTo(map);
    return;
  }

  const nzTopo = lf.tileLayer(
    'https://basemaps.linz.govt.nz/v1/tiles/topo-raster/WebMercatorQuad/{z}/{x}/{y}.webp?api=' +
      encodeURIComponent(LINZ_BASEMAPS_KEY),
    {
      maxZoom: 17,
      attribution:
        'NZ Topo50 &copy; <a href="https://www.linz.govt.nz/">Toitū Te Whenua LINZ</a>, ' +
        '<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
    }
  );
  const bases: Record<string, Leaflet.TileLayer> = { [OPEN_TOPO_MAP]: openTopo, [NZ_TOPO_50]: nzTopo };
  (bases[storageGet(NZ_BASE_LAYER_KEY) ?? ''] ?? openTopo).addTo(map);
  map.on('baselayerchange', (e: Leaflet.LayersControlEvent) => {
    if (e.name in bases) storageSet(NZ_BASE_LAYER_KEY, e.name);
  });
  lf.control.layers(bases, undefined, { position: 'topright' }).addTo(map);
}
