/**
 * Who the map and the guides' data come from: the label on the map, the lines
 * behind its ⓘ, and the app-wide list in Settings → About.
 *
 * OpenStreetMap's ODbL and the CC BY sources (trail data, contours, tree
 * canopy, NZ Topo50) require a visible credit. MapLibre's own attribution control is off
 * (it reads the style's `attribution` strings, which the offline style does not
 * carry), so the credit is ours to draw: one list for the base map that
 * actually mounted — the Tracknotes basemap (`@lib/basemap-style`), online or
 * offline — its contours, canopy and (online) relief, NZ Topo50 when the
 * hiker picked it on a New Zealand guide, and the trail's own
 * `config.dataSource`.
 *
 * The online map's label glyphs come from OpenFreeMap's font server; the fonts
 * (Noto Sans, SIL OFL) need no credit on the map, so none is drawn.
 *
 * Outside the feature slices because the map and Settings both use it.
 */

import { NZ_TOPO_50_SOURCE_URL } from '@lib/nz-topo50';
import { safeHttpUrl } from '@lib/poi-display';
import type { BushArea } from '@lib/bush-map';
import { isOnlineView, type MapBasemap, type Topo50Drawn } from '../features/map/map-style';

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

const BASEMAP_LINE: CreditLine = {
  label: 'Base map',
  text: 'The Protomaps basemap, online and in offline maps.',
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

export const CANOPY_LINE: CreditLine = {
  label: 'Tree canopy',
  text: 'Hansen/UMD/Google/USGS/NASA Global Forest Change tree cover (CC BY 4.0).',
};

export const VEGETATION_LINE: CreditLine = {
  label: 'Vegetation',
  text:
    'Digital Earth Australia Fractional Cover, © Commonwealth of Australia ' +
    '(Geoscience Australia), CC BY 4.0.',
  url: 'https://www.dea.ga.gov.au/',
  linkText: 'dea.ga.gov.au',
};

/** The point cloud behind a guide's bush map, which Tracknotes processed. */
export function bushLine(area: BushArea): CreditLine {
  const { text, licence, url } = area.credit;
  return {
    label: 'Bush map',
    text: `${text} (${area.surveyed}), ${licence}; processed by Tracknotes.`,
    url,
    linkText: url.replace(/^https:\/\//, ''),
  };
}

const RELIEF_LINE: CreditLine = {
  label: 'Relief',
  text: '© Mapterhorn (online map).',
  url: 'https://mapterhorn.com/attribution',
  linkText: 'mapterhorn.com/attribution',
};

export const CONTOURS_LINE: CreditLine = {
  label: 'Contours',
  text:
    'Copernicus GLO-30 DEM (© DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018, ' +
    'provided under COPERNICUS by the European Union and ESA). Near New Zealand trails, ' +
    'LiDAR elevation sourced from the LINZ Data Service (CC BY 4.0).',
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
/**
 * Every credit for the map as it is drawn: the base map (none for the bare
 * fallback style), OpenStreetMap, contours, tree canopy, relief (online only:
 * offline packs carry no DEM), then the trail's data. Canopy is credited
 * whenever the basemap is drawn, whether or not this pack or the worker has it
 * yet: the source is the basemap's, and over-crediting costs nothing.
 *
 * `topo50` is which NZ Topo50 was drawn (the hiker's pick on an NZ guide;
 * `map-style` `Topo50Drawn`). Online over the online basemap it replaces the
 * basemap, its contours, canopy and relief, none of which are drawn; over an
 * offline pack, online or from section packs, it comes first and the pack's
 * credits stay, since the pack shows wherever Topo50 does not; section packs
 * alone (`'pack-only'`) leave only Topo50, OpenStreetMap (the POIs) and the
 * trail. A section pack's line says Tracknotes reprojected and tiled it. The
 * bare fallback has no Topo50.
 *
 * `view` is the background map drawn: the relief, vegetation and bush views draw
 * no canopy, and the last two add their own source (`bushArea` for the bush map).
 */
export function mapCredits(
  basemap: CreditBasemap,
  dataSource: unknown,
  topo50: Topo50Drawn = null,
  view: MapBasemap = 'default',
  bushArea?: BushArea,
): CreditLine[] {
  const lines: CreditLine[] = [];
  const drawn = basemap === null ? null : topo50;
  if (drawn === 'online') lines.push(NZ_TOPO50_LINE);
  if (drawn === 'pack' || drawn === 'pack-only') lines.push(NZ_TOPO50_PACK_LINE);
  // Topo50 alone: no Tracknotes basemap layer (nor its contours) is drawn.
  const topo50Only = drawn === 'pack-only' || (drawn === 'online' && basemap === 'online');
  const basemapDrawn = basemap !== null && !topo50Only;
  if (basemapDrawn) lines.push(BASEMAP_LINE);
  lines.push(OSM_LINE);
  if (!topo50Only) lines.push(CONTOURS_LINE);
  if (basemapDrawn && !isOnlineView(view)) lines.push(CANOPY_LINE);
  if (basemapDrawn && view === 'vegetation') lines.push(VEGETATION_LINE);
  if (basemapDrawn && view === 'bush' && bushArea) lines.push(bushLine(bushArea));
  if (basemapDrawn && basemap === 'online') lines.push(RELIEF_LINE);
  const trail = trailDataCredit(dataSource);
  if (trail) lines.push(trail);
  return lines;
}

/**
 * The short credit drawn on the map itself, which the OSMF's attribution
 * guidelines ask to be visible there rather than only behind a button.
 */
export function mapCreditLabel(basemap: CreditBasemap, topo50: Topo50Drawn = null): string {
  if (basemap !== null && topo50 !== null) {
    if (topo50 === 'pack-only' || (topo50 === 'online' && basemap === 'online')) {
      return 'NZ Topo50 LINZ CC BY 4.0';
    }
    return 'NZ Topo50 LINZ · Protomaps © OpenStreetMap';
  }
  return basemap ? 'Protomaps © OpenStreetMap' : '© OpenStreetMap';
}

/** The app-wide credits Settings → About lists (no trail, no particular base map). */
export function appCredits(): CreditLine[] {
  return [
    OSM_LINE,
    BASEMAP_LINE,
    NZ_TOPO50_LINE,
    CONTOURS_LINE,
    CANOPY_LINE,
    RELIEF_LINE,
    VEGETATION_LINE,
    CLIMATE_LINE,
  ];
}
