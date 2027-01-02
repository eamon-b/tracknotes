/**
 * The background map the trail and plan pages draw on.
 *
 * The default everywhere is the Tracknotes basemap: our own vector map
 * (`@lib/basemap-style`, canopy topo in the light theme and night in the dark),
 * drawn by MapLibre GL as one Leaflet layer under every overlay, and switched
 * with the site theme. OpenTopoMap is the alternative. A New Zealand trail
 * also offers NZ Topo50, the map New Zealand trampers carry: 20 m contours,
 * huts, tracks and fords as Toitū Te Whenua LINZ surveys them, served by the
 * LINZ Data Service.
 *
 * Two more views of the Tracknotes basemap swap its land cover for one
 * dataset each: "LiDAR relief" (the shape of the ground, from LiDAR where it
 * has been flown) and, on an Australian trail, "Vegetation" (how much of the
 * ground stays green, latest year). Each shows a key saying what it draws.
 * A trail with a LiDAR point cloud processed (`@lib/bush-map`) also offers
 * "Bush map": vegetation thickness, cliffs and possible boulders in
 * orienteering colours.
 * The hiker picks one in the layers control; the choice is
 * remembered in this browser.
 */

import type * as Leaflet from 'leaflet';
import {
  basemapAttribution,
  buildBasemapStyle,
  BUSH_CLASSES,
  BUSH_INK,
  CANOPY_MIN_ZOOM,
  LIDAR_DEM,
  MAPTERHORN_DEM,
  ONLINE_FONTS,
  ONLINE_GLYPHS,
  type BasemapSources,
  type BasemapStyle,
  type BasemapTheme,
  type BasemapView,
} from '@lib/basemap-style';
import { BUSH_ZOOM_HINT, bushAreaFor, bushShowsAt, bushSource, type BushArea } from '@lib/bush-map';
import { NZ_TOPO_50_SUBDOMAINS, nzTopo50TileUrl } from '@lib/nz-topo50';
import { DEA_GREEN_COVER_SOURCE, GREEN_COVER_RAMP } from '@lib/vegetation-cover';
import { onThemeChange } from '../theme';

export const TRACKNOTES_MAP = 'Tracknotes';
export const LIDAR_RELIEF = 'LiDAR relief';
export const VEGETATION = 'Vegetation';
export const BUSH_MAP = 'Bush map (LiDAR)';
export const OPEN_TOPO_MAP = 'OpenTopoMap';
export const NZ_TOPO_50 = 'NZ Topo50 (LINZ)';

/** localStorage key of the base layer the hiker last picked on an NZ trail. */
export const NZ_BASE_LAYER_KEY = 'tracknotes:nz-base-layer';
/** localStorage key of the base layer the hiker last picked anywhere else. */
export const BASE_LAYER_KEY = 'tracknotes:base-layer';

/** The deepest zoom any base layer is drawn to (OpenTopoMap and Topo50 stop at 17). */
const MAX_ZOOM = 17;

/** Production tile hosts; `VITE_BASEMAP_TILE_URL` / `VITE_CONTOUR_TILE_URL` override them (a local tile server). */
export const DEFAULT_BASEMAP_TILE_URL = 'https://tiles.tracknotes.info';
export const DEFAULT_CONTOUR_TILE_URL = 'https://tiles.contour-map-tiles.net';

const trimSlash = (url: string): string => url.replace(/\/+$/, '');

/** The tile hosts, from the environment or the production defaults. */
function tileHosts(env: { VITE_BASEMAP_TILE_URL?: string; VITE_CONTOUR_TILE_URL?: string }): {
  tiles: string;
  contours: string;
} {
  return {
    tiles: trimSlash(env.VITE_BASEMAP_TILE_URL || DEFAULT_BASEMAP_TILE_URL),
    contours: trimSlash(env.VITE_CONTOUR_TILE_URL || DEFAULT_CONTOUR_TILE_URL),
  };
}

/**
 * The Tracknotes basemap's sources: the Protomaps base map from our tile
 * host, the world contours, Mapterhorn relief and, when `canopy` is set (the
 * tile worker's `/health` says the canopy archive is there, see
 * `canopyAvailable`), the canopy classes. Without them the style's OSM
 * forest stands in.
 */
export function tracknotesSources(
  env: { VITE_BASEMAP_TILE_URL?: string; VITE_CONTOUR_TILE_URL?: string } = import.meta.env,
  opts: { canopy?: boolean } = {}
): BasemapSources {
  const { tiles, contours } = tileHosts(env);
  const sources: BasemapSources = {
    base: { type: 'vector', tiles: [`${tiles}/base/{z}/{x}/{y}.pbf`], maxzoom: 15 },
    contour: { type: 'vector', tiles: [`${contours}/world/{z}/{x}/{y}.pbf`], minzoom: 9, maxzoom: 15 },
    dem: MAPTERHORN_DEM,
  };
  if (opts.canopy) {
    sources.canopy = {
      type: 'vector',
      tiles: [`${tiles}/canopy/{z}/{x}/{y}.pbf`],
      minzoom: CANOPY_MIN_ZOOM,
      maxzoom: 12,
    };
  }
  return sources;
}

/**
 * A view's sources: every view but the topo reads the terrain at LiDAR detail
 * and draws no canopy. The bush view needs the area it draws.
 */
export function viewSources(
  view: BasemapView,
  env: { VITE_BASEMAP_TILE_URL?: string; VITE_CONTOUR_TILE_URL?: string } = import.meta.env,
  opts: { canopy?: boolean; bushArea?: BushArea } = {}
): BasemapSources {
  if (view === 'topo') return tracknotesSources(env, opts);
  const sources: BasemapSources = { ...tracknotesSources(env), dem: LIDAR_DEM };
  if (view === 'vegetation') sources.vegetation = DEA_GREEN_COVER_SOURCE;
  if (view === 'bush' && opts.bushArea) sources.bush = bushSource(opts.bushArea);
  return sources;
}

/** Maps narrower than this open a view's key closed: it would cover the trail. */
const KEY_OPEN_MIN_WIDTH = 500;

/** What each view's key says (static HTML, a summary and its body). */
const VIEW_KEYS: Partial<Record<BasemapView, string>> = {
  relief:
    '<summary>Shape of the ground</summary>' +
    'The ground under the trees, from LiDAR where it has been flown (1–5 m detail). ' +
    'Smooth, blurry ground is 30 m satellite data. Surveys can be years old.',
  vegetation:
    '<summary>Ground that stays green all year</summary>' +
    `<span class="map-view-key-ramp" style="background:linear-gradient(to right,${GREEN_COVER_RAMP.join(',')})"></span>` +
    '<span class="map-view-key-scale"><span>0%</span><span>50%</span><span>100%</span></span>' +
    'Seen from above by satellite at 30 m, latest full year. It cannot see scrub under trees.',
};

/** The key's title, or why there is no bush to see. `zoom` is Leaflet's, one more than MapLibre's. */
function bushKeyTitle(area: BushArea, zoom: number): string {
  return bushShowsAt(zoom - 1) ? `Bush in ${area.surveyed}` : BUSH_ZOOM_HINT;
}

/** The bush map's key: its colours follow the theme, so each swatch carries both. */
function bushKey(area: BushArea, zoom: number): string {
  const swatch = (light: string, dark: string, label: string, mark = ''): string =>
    `<li><i class="${mark}" style="--key-light:${light};--key-dark:${dark}"></i>${label}</li>`;
  const clear = BUSH_CLASSES[1];
  const swatches = [
    ...BUSH_CLASSES.map(k => swatch(k.light, k.dark, k.label)),
    swatch(BUSH_INK.light.ground, BUSH_INK.dark.ground, 'Laser saw too little ground'),
    swatch(clear.light, clear.dark, 'Steep drop, 3 m or more', 'is-cliff'),
    ...(area.boulders ? [swatch(clear.light, clear.dark, 'Possible boulder', 'is-boulder')] : []),
  ].join('');
  return (
    `<summary>${bushKeyTitle(area, zoom)}</summary><ul class="map-view-key-list">${swatches}</ul>` +
    `Worked out by computer from LiDAR and not checked on the ground. ${area.boulders ? 'Cliffs and boulders can be missing.' : 'Cliffs can be missing, and boulders are not shown.'} ` +
    'Vegetation has grown since.'
  );
}

/** How long the canopy health check may take before the map goes without it. */
export const HEALTH_TIMEOUT_MS = 2500;

/**
 * Whether the tile worker's `/health` reports the canopy archive ok, as the
 * phone checks it (mobile/src/services/online-style-service.ts). Until the
 * archive is uploaded the worker answers every canopy tile with an (uncached)
 * error, so the map must not ask for them. Never throws: an unreachable
 * worker, a timeout or a body that is not the expected JSON all answer false.
 * The top-level status describes the worker's default archive only, so a 503
 * still carries a usable body.
 */
export async function canopyAvailable(
  env: { VITE_BASEMAP_TILE_URL?: string } = import.meta.env,
  timeoutMs = HEALTH_TIMEOUT_MS
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${tileHosts(env).tiles}/health`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok && response.status !== 503) return false;
    const body = (await response.json()) as { sources?: Record<string, { ok?: unknown } | undefined> } | null;
    return body?.sources?.canopy?.ok === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** The basemap theme for the site theme `<html data-theme>` shows now. */
export function currentBasemapTheme(): BasemapTheme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

/** The Tracknotes basemap style for a theme. */
export function tracknotesStyle(
  theme: BasemapTheme,
  sources: BasemapSources,
  view: BasemapView = 'topo'
): BasemapStyle {
  return buildBasemapStyle({ theme, view, sources, glyphs: ONLINE_GLYPHS, fonts: ONLINE_FONTS });
}

/**
 * MapLibre GL needs WebGL 2. Without it (an old phone, a locked-down
 * browser) the Tracknotes map is not offered and OpenTopoMap is the default.
 */
export function supportsWebGL2(): boolean {
  try {
    if (typeof WebGL2RenderingContext === 'undefined') return false;
    const gl = document.createElement('canvas').getContext('webgl2');
    // Release the probe's context: browsers cap how many a page may hold.
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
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

type GlModule = typeof import('./tracknotes-gl');

/** MapLibre's report that its worker script did not load; it has no error class of its own. */
function isWorkerLoadFailure(event: { error?: { message?: string } }): boolean {
  return !!event.error?.message?.startsWith('Worker failed to load');
}

/**
 * While the Tracknotes basemap is shown its long credit line is kept to one
 * line clear of the scale bar (`.basemap-compact-attribution` in styles.css),
 * and opens out on hover, focus or a tap.
 */
function compactAttribution(map: Leaflet.Map): { on: () => void; off: () => void } {
  const el = map.attributionControl?.getContainer();
  const fit = (): void => {
    if (el) el.style.maxWidth = `${Math.max(map.getSize().x - 130, 120)}px`;
  };
  el?.addEventListener('click', e => {
    if (!(e.target instanceof Element && e.target.closest('a'))) el.classList.toggle('is-open');
  });
  return {
    on: () => {
      if (!el) return;
      map.getContainer().classList.add('basemap-compact-attribution');
      fit();
      map.on('resize', fit);
    },
    off: () => {
      if (!el) return;
      map.getContainer().classList.remove('basemap-compact-attribution');
      el.classList.remove('is-open');
      el.style.maxWidth = '';
      map.off('resize', fit);
    },
  };
}

/**
 * Make a GL layer's start-up failure recoverable. If `new maplibregl.Map`
 * throws inside the plugin's `onAdd` (WebGL refused after all), Leaflet has
 * already registered the layer's move/zoom handlers, and the plugin's own
 * `onRemove` would throw on the missing GL map before they come off, leaving
 * every pan to throw. So `onAdd` reports the error instead of throwing, and
 * `onRemove` with no GL map only takes the layer's container off the page.
 */
function guardStart(layer: Leaflet.MaplibreGL, onError: (error: unknown) => void): void {
  const internal = layer as unknown as {
    onAdd: (map: Leaflet.Map) => unknown;
    onRemove: (map: Leaflet.Map) => unknown;
    _glMap?: unknown;
    _container?: HTMLElement;
  };
  const onAdd = internal.onAdd;
  const onRemove = internal.onRemove;
  internal.onAdd = function (this: typeof internal, map) {
    try {
      return onAdd.call(this, map);
    } catch (error) {
      onError(error);
      return this;
    }
  };
  internal.onRemove = function (this: typeof internal, map) {
    if (this._glMap) return onRemove.call(this, map);
    this._container?.remove();
    return this;
  };
}

/**
 * The Tracknotes basemap as a Leaflet layer the layers control can hold
 * before MapLibre has loaded: a layer group that, when first added to the
 * map, imports `tracknotes-gl.ts` and puts the GL layer in itself. The GL
 * map follows the site theme by re-setting its style. If MapLibre cannot
 * start (no WebGL after all, or the import fails) `onFail` is called once.
 * `view` picks what the basemap's ground shows; a view with a key shows it in
 * the bottom left corner while it is the base layer.
 */
function tracknotesLayer(
  lf: typeof Leaflet,
  map: Leaflet.Map,
  view: BasemapView,
  onFail: () => void,
  loadGl: () => Promise<GlModule>,
  checkCanopy: () => Promise<boolean>,
  bushArea?: BushArea
): Leaflet.LayerGroup {
  let sources: BasemapSources | null = null;
  const group = lf.layerGroup();
  const credits = compactAttribution(map);
  group.on('remove', credits.off);
  const shownBush = view === 'bush' ? bushArea : undefined;
  const keyHtml = shownBush ? () => bushKey(shownBush, map.getZoom()) : () => VIEW_KEYS[view] ?? '';
  if (shownBush || VIEW_KEYS[view]) {
    const key = new lf.Control({ position: 'bottomleft' });
    key.onAdd = () => {
      const el = document.createElement('details');
      el.className = 'map-view-key';
      el.innerHTML = keyHtml();
      el.open = map.getSize().x >= KEY_OPEN_MIN_WIDTH;
      lf.DomEvent.disableClickPropagation(el);
      return el;
    };
    group.on('add', () => {
      if (!failed) key.addTo(map);
    });
    group.on('remove', () => key.remove());
    if (shownBush) {
      const retitle = (): void => {
        const title = key.getContainer()?.querySelector('summary');
        if (title) title.textContent = bushKeyTitle(shownBush, map.getZoom());
      };
      group.on('add', () => map.on('zoomend', retitle));
      group.on('remove', () => map.off('zoomend', retitle));
    }
  }
  let gl: Leaflet.MaplibreGL | null = null;
  let loading = false;
  let failed = false;

  const fail = (error: unknown): void => {
    if (failed) return;
    failed = true;
    console.warn('Tracknotes basemap unavailable, falling back to OpenTopoMap:', error);
    onFail();
  };

  // Take a GL layer that failed to start off again: through Leaflet, so the
  // move/zoom handlers it registered before onAdd threw come off too
  // (guardStart keeps onRemove from throwing), then fall back.
  const abandon = (layer: Leaflet.MaplibreGL, error: unknown): void => {
    try {
      group.removeLayer(layer);
    } catch {
      // nothing more to undo
    }
    fail(error);
  };

  const show = (layer: Leaflet.MaplibreGL): void => {
    try {
      group.addLayer(layer);
    } catch (error) {
      abandon(layer, error);
    }
  };

  group.on('add', () => {
    if (failed) return;
    credits.on();
    if (gl) {
      // Re-added: the group re-adds its own children, unless the hiker
      // switched away while MapLibre was still loading.
      if (!group.hasLayer(gl)) show(gl);
      return;
    }
    if (loading) return;
    loading = true;
    // The health check runs alongside the library load, so it costs no time.
    Promise.all([loadGl(), checkCanopy()])
      .then(([{ maplibreGL }, canopy]) => {
        const resolved = viewSources(view, import.meta.env, { canopy, bushArea });
        sources = resolved;
        // The layer hands `customAttribution` to Leaflet's attribution
        // control (MapLibre's own control stays off).
        const layer = maplibreGL({
          style: tracknotesStyle(currentBasemapTheme(), resolved, view) as never,
          attributionControl: { customAttribution: basemapAttribution(resolved).join(' | ') },
        });
        gl = layer;
        // onAdd runs inside Leaflet's addLayer; leave it before undoing it.
        guardStart(layer, error => queueMicrotask(() => abandon(layer, error)));
        // MapLibre logs every failed tile (offline, say) to the console unless someone listens; the layers that
        // have tiles still draw, so there is nothing to tell the hiker. Without its worker, though, nothing draws at
        // all (a page left open across a deploy, say), so that one falls back.
        gl.on('add', () =>
          layer.getMaplibreMap()?.on('error', event => {
            if (isWorkerLoadFailure(event)) queueMicrotask(() => abandon(layer, event.error));
          })
        );
        if (map.hasLayer(group)) show(gl);
      })
      .catch(fail);
  });

  onThemeChange(() => {
    if (!gl || !sources) return;
    const style = tracknotesStyle(currentBasemapTheme(), sources, view);
    (gl.options as { style?: unknown }).style = style;
    gl.getMaplibreMap()?.setStyle(style as never);
  });

  return group;
}

/**
 * Add the background map to `map`: the Tracknotes basemap by default, with a
 * top-right layers control offering its LiDAR relief view, its vegetation view
 * on an Australian trail, the bush map where there is one, OpenTopoMap (and NZ Topo50 on a New Zealand trail),
 * starting on the one the hiker last picked here. A stored name the control
 * does not offer falls back to the default.
 */
export function addBaseLayers(
  lf: typeof Leaflet,
  map: Leaflet.Map,
  opts: {
    newZealand: boolean;
    australia?: boolean;
    /** The bundled trail's id: a trail with a bush map area offers it. */
    trailId?: string;
    loadGl?: () => Promise<GlModule>;
    checkCanopy?: () => Promise<boolean>;
  }
): void {
  map.setMaxZoom(MAX_ZOOM);
  const openTopo = lf.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: MAX_ZOOM,
    attribution: 'Map data: &copy; OpenStreetMap contributors, SRTM | Map style: &copy; OpenTopoMap',
  });
  const bases: Record<string, Leaflet.Layer> = {};
  if (supportsWebGL2()) {
    const views: [string, BasemapView][] = [
      [TRACKNOTES_MAP, 'topo'],
      [LIDAR_RELIEF, 'relief'],
    ];
    if (opts.australia) views.push([VEGETATION, 'vegetation']);
    const bushArea = bushAreaFor(opts.trailId);
    if (bushArea) views.push([BUSH_MAP, 'bush']);
    const loadGl = opts.loadGl ?? (() => import('./tracknotes-gl'));
    const checkCanopy = opts.checkCanopy ?? (() => canopyAvailable());
    // One view failing means MapLibre cannot run here: drop them all and show
    // OpenTopoMap instead.
    const dropViews = (): void => {
      for (const [name] of views) {
        const layer = bases[name];
        if (!layer) continue;
        control.removeLayer(layer);
        delete bases[name];
        if (!map.hasLayer(layer)) continue;
        try {
          map.removeLayer(layer);
        } catch {
          // a GL layer that failed to start may not come off cleanly
        }
        openTopo.addTo(map);
      }
    };
    for (const [name, view] of views) {
      // Only the topo draws canopy, so only it asks whether there is any.
      const canopy = view === 'topo' ? checkCanopy : async () => false;
      bases[name] = tracknotesLayer(lf, map, view, dropViews, loadGl, canopy, bushArea);
    }
  }
  bases[OPEN_TOPO_MAP] = openTopo;
  if (opts.newZealand) {
    bases[NZ_TOPO_50] = lf.tileLayer(nzTopo50TileUrl('{s}'), {
      subdomains: NZ_TOPO_50_SUBDOMAINS.join(''),
      maxZoom: MAX_ZOOM,
      attribution:
        'NZ Topo50 sourced from the <a href="https://data.linz.govt.nz/">LINZ Data Service</a>, ' +
        '<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>',
    });
  }
  const key = opts.newZealand ? NZ_BASE_LAYER_KEY : BASE_LAYER_KEY;
  const stored = storageGet(key);
  const offered = (name: string | null): name is string =>
    name !== null && Object.prototype.hasOwnProperty.call(bases, name);
  const initial = offered(stored) ? bases[stored] : Object.values(bases)[0];
  map.on('baselayerchange', (e: Leaflet.LayersControlEvent) => {
    if (offered(e.name)) storageSet(key, e.name);
  });
  const control = lf.control.layers(bases, undefined, { position: 'topright' }).addTo(map);
  initial.addTo(map);
}
