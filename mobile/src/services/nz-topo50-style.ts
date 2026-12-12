/**
 * NZ Topo50 as the guide map's background on a New Zealand guide (#414).
 *
 * The hiker picks it in the map's layers sheet (`settings-store` `nzBasemap`);
 * OpenFreeMap stays the default. The tiles come from the LINZ Data Service
 * (`@lib/nz-topo50`), 256 px raster PNGs, online only for now: offline Topo50
 * packs are a later step (`plans/mobile-nz-topo50.md`).
 *
 * Two ways it reaches the map, both through {@link addTopo50Layer}:
 *  - online, {@link topo50OnlineStyle}: Liberty cut down to its background
 *    (kept for its glyph server and sprite, which the overlay labels use), with
 *    no contour layers — Topo50 prints its own 20 m contours, and a second set
 *    from another DEM would disagree with them;
 *  - over the downloaded vector pack's style (tile-manager), while the
 *    device is online: Topo50 covers the pack, contours included, and the
 *    pack shows wherever a Topo50 tile fails.
 *    With no network the map pane asks for the pack alone (`effectiveBasemap`
 *    in features/map/map-style), because MapLibre overzooms cached Topo50
 *    tiles into a blur over the whole pack rather than letting it show.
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

/**
 * Add the Topo50 source and layer on top of every layer already in `style`
 * (the app's own overlays are added after, by the map component, so they stay
 * above it). Takes ownership of `style`'s `sources` and `layers`: pass a clone.
 */
export function addTopo50Layer<T extends StyleDoc>(style: T, theme: MapTheme): T {
  style.sources[TOPO50_SOURCE_ID] = {
    type: 'raster',
    tiles: NZ_TOPO_50_SUBDOMAINS.map((s) => nzTopo50TileUrl(s)),
    tileSize: 256,
    maxzoom: TOPO50_MAX_ZOOM,
    // No requests for tiles outside New Zealand, where the layer has nothing.
    bounds: [NZ_BOUNDS.minLon, NZ_BOUNDS.minLat, NZ_BOUNDS.maxLon, NZ_BOUNDS.maxLat],
    attribution: NZ_TOPO_50_CREDIT,
  };
  style.layers.push({
    id: TOPO50_LAYER_ID,
    type: 'raster',
    source: TOPO50_SOURCE_ID,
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
