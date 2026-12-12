/**
 * NZ Topo50 as the guide map's background on a New Zealand guide (#414).
 *
 * The hiker picks it in the map's layers sheet (`settings-store` `nzBasemap`);
 * OpenFreeMap stays the default. The tiles come from the LINZ Data Service
 * (`@lib/nz-topo50`), 256 px raster PNGs, online, or from the optional
 * Topo50 section packs downloaded on the Offline maps screen
 * (`plans/mobile-nz-topo50.md`).
 *
 * The ways it reaches the map:
 *  - online, {@link topo50OnlineStyle}: Liberty cut down to its background
 *    (kept for its glyph server and sprite, which the overlay labels use), with
 *    no contour layers — Topo50 prints its own 20 m contours, and a second set
 *    from another DEM would disagree with them;
 *  - over the downloaded vector pack's style (tile-manager), the LINZ tiles
 *    ({@link addTopo50Layer}) only while the device is online: with no
 *    network MapLibre overzooms cached Topo50 tiles into a blur over the whole
 *    pack rather than letting it show; and the downloaded section packs
 *    ({@link addTopo50PackLayer}) above them, online or not;
 *  - a section pack with no vector pack under it: the offline template's
 *    background (tile-service `buildTopo50PackBase`) and the pack.
 *
 * The layer is added after the night repaint, never through it: the repaint
 * dims a raster to a third of its brightness, which suits shaded relief, not a
 * printed map someone has to read. Topo50 is only toned down at night.
 */

import {
  NZ_BOUNDS,
  NZ_TOPO_50_CREDIT,
  NZ_TOPO_50_SUBDOMAINS,
  nzTopo50TileUrl,
  type LatLonBounds,
} from '@lib/nz-topo50';
import type { MapTheme } from '../features/map/map-style';

/** Source and layer id in the style document. */
export const TOPO50_SOURCE_ID = 'nz-topo50';
export const TOPO50_LAYER_ID = 'nz-topo50';

/**
 * Past z16 MapLibre scales the z16 tiles up rather than asking for more: the
 * map's native resolution (4.2 m a pixel) is about z15, so deeper tiles are
 * the service upsampling the same pixels.
 */
export const TOPO50_MAX_ZOOM = 16;

/**
 * `raster-brightness-max` per theme: the printed map as it is by day, dimmed a
 * little at night so it is not a white slab in a dark app.
 */
export const TOPO50_BRIGHTNESS_MAX: Record<MapTheme, number> = { light: 1, dark: 0.8 };

type StyleDoc = Record<string, unknown> & {
  sources: Record<string, unknown>;
  layers: { id: string; type?: string }[];
};

/** Where an online Topo50 layer may ask for tiles, and what it is called. */
export interface Topo50OnlineOptions {
  /**
   * Source and layer id (default {@link TOPO50_SOURCE_ID}). One per section
   * when only some sections are downloaded; each id starts `nz-topo50`, which
   * the map's tile-failure log filter matches.
   */
  id?: string;
  /** Default: all of New Zealand. */
  bounds?: LatLonBounds;
}

/**
 * Add the online Topo50 source and layer on top of every layer already in
 * `style` (the app's own overlays are added after, by the map component, so
 * they stay above it). Takes ownership of `style`'s `sources` and `layers`:
 * pass a clone.
 *
 * Only for a phone that is online: with no signal MapLibre fills the layer
 * from whatever lower-zoom Topo50 tiles it has cached, scaled up, so it never
 * lets the map under it show through.
 */
export function addTopo50Layer<T extends StyleDoc>(
  style: T,
  theme: MapTheme,
  { id = TOPO50_SOURCE_ID, bounds = NZ_BOUNDS }: Topo50OnlineOptions = {},
): T {
  style.sources[id] = {
    type: 'raster',
    tiles: NZ_TOPO_50_SUBDOMAINS.map((s) => nzTopo50TileUrl(s)),
    tileSize: 256,
    maxzoom: TOPO50_MAX_ZOOM,
    // No requests for tiles outside the area asked for: New Zealand, where the
    // layer has anything, or a section not downloaded to the phone.
    bounds: [bounds.minLon, bounds.minLat, bounds.maxLon, bounds.maxLat],
    attribution: NZ_TOPO_50_CREDIT,
  };
  style.layers.push({
    id,
    type: 'raster',
    source: id,
    paint: { 'raster-brightness-max': TOPO50_BRIGHTNESS_MAX[theme] },
  } as { id: string; type: string });
  return style;
}

/** Source and layer id of a downloaded section pack (`nz-topo50-pack-north`). */
export function topo50PackLayerId(section: string): string {
  return `nz-topo50-pack-${section}`;
}

/**
 * Add a downloaded Topo50 section pack (a raster mbtiles: `url` is its
 * `mbtiles://` path, tile-service `rasterPackUrl`) on top of `style`. The
 * pack's own metadata gives MapLibre its zoom range (z8–z15; deeper zooms
 * scale the z15 tiles up) and bounds. Outside the pack's corridor there are no
 * tiles at all, so whatever is under it — the vector pack — shows there.
 * Dimmed at night as the online layer is.
 */
export function addTopo50PackLayer<T extends StyleDoc>(
  style: T,
  theme: MapTheme,
  pack: { section: string; url: string },
): T {
  const id = topo50PackLayerId(pack.section);
  style.sources[id] = {
    type: 'raster',
    url: pack.url,
    // A raster source's default is 512; the pack's tiles are 256 px.
    tileSize: 256,
    attribution: NZ_TOPO_50_CREDIT,
  };
  style.layers.push({
    id,
    type: 'raster',
    source: id,
    paint: { 'raster-brightness-max': TOPO50_BRIGHTNESS_MAX[theme] },
  } as { id: string; type: string });
  return style;
}

/**
 * The online Topo50 style from a prepared (cloned, and for dark repainted)
 * Liberty document: its `background` layers alone, then Topo50. Everything
 * else Liberty draws would only be buried under the raster, at the cost of its
 * tile requests.
 */
export function topo50OnlineStyle<T extends StyleDoc>(base: T, theme: MapTheme): T {
  const style = {
    ...base,
    // Liberty's vector sources would never be drawn; leave them out so nothing
    // fetches their TileJSON.
    sources: {},
    layers: base.layers.filter((layer) => layer.type === 'background'),
  };
  return addTopo50Layer(style, theme);
}
