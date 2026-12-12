/**
 * The background map the trail and plan pages draw on.
 *
 * Everywhere it is OpenTopoMap. A New Zealand trail also offers NZ Topo50,
 * the map New Zealand trampers carry: 20 m contours, huts, tracks and fords as
 * Toitū Te Whenua LINZ surveys them, served by the LINZ Data Service. The hiker picks
 * one in the layers control; the choice is remembered in this browser.
 * OpenTopoMap stays the default.
 */

import type * as Leaflet from 'leaflet';
import { nzTopo50TileUrl } from '@lib/nz-topo50';

export const OPEN_TOPO_MAP = 'OpenTopoMap';
export const NZ_TOPO_50 = 'NZ Topo50 (LINZ)';

/** localStorage key of the base layer the hiker last picked on an NZ trail. */
export const NZ_BASE_LAYER_KEY = 'tracknotes:nz-base-layer';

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

  const nzTopo = lf.tileLayer(nzTopo50TileUrl('{s}'), {
    subdomains: 'abcd',
    maxZoom: 17,
    attribution:
      'NZ Topo50 sourced from the <a href="https://data.linz.govt.nz/">LINZ Data Service</a>, ' +
      '<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
  });
  const bases: Record<string, Leaflet.TileLayer> = { [OPEN_TOPO_MAP]: openTopo, [NZ_TOPO_50]: nzTopo };
  (bases[storageGet(NZ_BASE_LAYER_KEY) ?? ''] ?? openTopo).addTo(map);
  map.on('baselayerchange', (e: Leaflet.LayersControlEvent) => {
    if (e.name in bases) storageSet(NZ_BASE_LAYER_KEY, e.name);
  });
  lf.control.layers(bases, undefined, { position: 'topright' }).addTo(map);
}
