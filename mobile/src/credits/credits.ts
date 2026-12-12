/**
 * Who the map and the guides' data come from: the label on the map, the lines
 * behind its ⓘ, and the app-wide list in Settings → About.
 *
 * OpenStreetMap's ODbL and the CC BY sources (trail data, contours) require a
 * visible credit. MapLibre's own attribution control is off (it reads the
 * style's `attribution` strings, which the offline style does not carry), so
 * the credit is ours to draw: one list for the base map that actually mounted,
 * the contours, and the trail's own `config.dataSource`.
 *
 * Outside the feature slices because the map and Settings both use it.
 */

import { NZ_TOPO_50_SOURCE_URL } from '@lib/nz-topo50';
import { safeHttpUrl } from '@lib/poi-display';
import type { Topo50Drawn } from '../features/map/map-style';

/** The base map that mounted (`map-style`'s `MapStyleSource`), or null for the bare fallback. */
export type CreditBasemap = 'online' | 'offline' | null;

export interface CreditLine {
  /** What the line credits ("Base map", "Trail data"). */
  label: string;
  text: string;
  /** http(s) only; anything else is dropped and the line stays plain text. */
  url?: string;
  linkText?: string;
}

export const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

const OSM_LINE: CreditLine = {
  label: 'Map data',
  text: '© OpenStreetMap contributors, under the Open Database Licence.',
  url: OSM_COPYRIGHT_URL,
  linkText: 'openstreetmap.org/copyright',
};

/**
 * The credit on the "Find places along this route" screen: the POIs it saves
 * are OpenStreetMap data (ODbL), asked for through a public Overpass instance.
 */
export const POI_SEARCH_CREDIT: CreditLine = {
  label: 'Points of interest',
  text:
    '© OpenStreetMap contributors, under the Open Database Licence. Searched through a public ' +
    'Overpass API server.',
  url: OSM_COPYRIGHT_URL,
  linkText: 'openstreetmap.org/copyright',
};

const ONLINE_BASEMAP_LINE: CreditLine = {
  label: 'Base map',
  text: 'OpenFreeMap, © OpenMapTiles.',
  url: 'https://openfreemap.org/',
  linkText: 'openfreemap.org',
};

const OFFLINE_BASEMAP_LINE: CreditLine = {
  label: 'Base map',
  text: 'Offline maps cut from the Protomaps basemap.',
  url: 'https://protomaps.com/',
  linkText: 'protomaps.com',
};

/**
 * NZ Topo50, when the hiker picks it on a New Zealand guide (CC BY 4.0; the
 * wording follows LINZ's "sourced from the LINZ Data Service" and the website's).
 */
export const NZ_TOPO50_LINE: CreditLine = {
  label: 'NZ Topo50',
  text: 'Sourced from the Toitū Te Whenua LINZ Data Service and licensed for reuse under CC BY 4.0.',
  url: NZ_TOPO_50_SOURCE_URL,
  linkText: 'data.linz.govt.nz',
};

/**
 * NZ Topo50 from a downloaded section pack: the same source, and CC BY 4.0's
 * "indicate if changes were made" for the reprojection and tiling.
 */
export const NZ_TOPO50_PACK_LINE: CreditLine = {
  ...NZ_TOPO50_LINE,
  text:
    'Sourced from the Toitū Te Whenua LINZ Data Service and licensed for reuse under CC BY 4.0; ' +
    'reprojected and tiled by Tracknotes for offline use.',
};

export const CONTOURS_LINE: CreditLine = {
  label: 'Contours',
  text:
    'Copernicus GLO-30 DEM (© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, ' +
    'provided under COPERNICUS by the European Union and ESA).',
};

export const CLIMATE_LINE: CreditLine = {
  label: 'Climate',
  text: 'Open-Meteo historical weather API (CC BY 4.0).',
  url: 'https://open-meteo.com/',
  linkText: 'open-meteo.com',
};

/**
 * A trail's `config.dataSource` as a credit line, or null when it has none.
 * The config is read through an index signature, so the shape is checked here
 * rather than trusted.
 */
export function trailDataCredit(dataSource: unknown): CreditLine | null {
  if (!dataSource || typeof dataSource !== 'object') return null;
  const { text, url, linkText } = dataSource as Record<string, unknown>;
  if (typeof text !== 'string' || text.trim() === '') return null;
  const line: CreditLine = { label: 'Trail data', text: text.trim() };
  // Same rule as the web page's note: only a link that says http(s) is drawn.
  const safe =
    typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? safeHttpUrl(url) : undefined;
  if (safe) {
    line.url = safe;
    line.linkText = typeof linkText === 'string' && linkText.trim() ? linkText.trim() : safe;
  }
  return line;
}

/**
 * Every credit for the map as it is drawn: the base map that mounted (none for
 * the bare fallback style), OpenStreetMap, contours, then the trail's data.
 *
 * `topo50` is which NZ Topo50 was drawn (the hiker's pick on an NZ guide;
 * `map-style` `Topo50Drawn`). Online over OpenFreeMap it replaces OpenFreeMap
 * and the contours, which are not drawn; over an offline pack, online or from
 * section packs, it comes first and the pack's credits stay, since the pack
 * shows wherever Topo50 does not; section packs alone (`'pack-only'`) leave
 * only Topo50, OpenStreetMap (the POIs) and the trail. A section pack's line
 * says Tracknotes reprojected and tiled it. The bare fallback has no Topo50.
 */
export function mapCredits(
  basemap: CreditBasemap,
  dataSource: unknown,
  topo50: Topo50Drawn = null,
): CreditLine[] {
  const lines: CreditLine[] = [];
  const drawn = basemap === null ? null : topo50;
  if (drawn === 'online') lines.push(NZ_TOPO50_LINE);
  if (drawn === 'pack' || drawn === 'pack-only') lines.push(NZ_TOPO50_PACK_LINE);
  const vectorUnder = drawn !== 'pack-only';
  if (basemap === 'online' && drawn === null) lines.push(ONLINE_BASEMAP_LINE);
  if (basemap === 'offline' && vectorUnder) lines.push(OFFLINE_BASEMAP_LINE);
  lines.push(OSM_LINE);
  if (vectorUnder && !(drawn === 'online' && basemap === 'online')) lines.push(CONTOURS_LINE);
  const trail = trailDataCredit(dataSource);
  if (trail) lines.push(trail);
  return lines;
}

/**
 * The short credit drawn on the map itself, which the OSMF and OpenMapTiles
 * licences ask to be visible there rather than only behind a button.
 */
export function mapCreditLabel(basemap: CreditBasemap, topo50: Topo50Drawn = null): string {
  if (basemap !== null && topo50 !== null) {
    if (topo50 === 'pack-only' || (topo50 === 'online' && basemap === 'online')) {
      return 'NZ Topo50 LINZ CC BY 4.0';
    }
    return 'NZ Topo50 LINZ · Protomaps © OpenStreetMap';
  }
  if (basemap === 'online') return '© OpenMapTiles © OpenStreetMap';
  if (basemap === 'offline') return 'Protomaps © OpenStreetMap';
  return '© OpenStreetMap';
}

/** The app-wide credits Settings → About lists (no trail, no particular base map). */
export function appCredits(): CreditLine[] {
  return [
    OSM_LINE,
    ONLINE_BASEMAP_LINE,
    OFFLINE_BASEMAP_LINE,
    NZ_TOPO50_LINE,
    CONTOURS_LINE,
    CLIMATE_LINE,
  ];
}
