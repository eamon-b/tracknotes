import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Leaflet from 'leaflet';
import * as RealLeaflet from 'leaflet';
import { CANOPY_MIN_ZOOM } from '@lib/basemap-style';
import {
  canopyAvailable,
  BUSH_MAP,
  LIDAR_RELIEF,
  addBaseLayers,
  BASE_LAYER_KEY,
  NZ_BASE_LAYER_KEY,
  NZ_TOPO_50,
  OPEN_TOPO_MAP,
  VEGETATION,
  viewSources,
  tracknotesSources,
  TRACKNOTES_MAP,
} from './basemaps';
import { applyTheme } from '../theme';

describe('tracknotesSources', () => {
  it('uses the production tile hosts by default', () => {
    const s = tracknotesSources({});
    expect(s.base.tiles).toEqual(['https://tiles.tracknotes.info/base/{z}/{x}/{y}.pbf']);
    expect(s.contour?.tiles).toEqual(['https://tiles.contour-map-tiles.net/world/{z}/{x}/{y}.pbf']);
    expect(s.dem?.tiles).toEqual(['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp']);
  });

  it('takes the hosts from the environment', () => {
    const s = tracknotesSources({
      VITE_BASEMAP_TILE_URL: 'http://localhost:8787/',
      VITE_CONTOUR_TILE_URL: 'http://localhost:8788',
    });
    expect(s.base.tiles).toEqual(['http://localhost:8787/base/{z}/{x}/{y}.pbf']);
    expect(s.contour?.tiles).toEqual(['http://localhost:8788/world/{z}/{x}/{y}.pbf']);
  });

  it('leaves the canopy out unless the worker says it is there', () => {
    expect(tracknotesSources({}).canopy).toBeUndefined();
    expect(tracknotesSources({}, { canopy: true }).canopy).toEqual({
      type: 'vector',
      tiles: ['https://tiles.tracknotes.info/canopy/{z}/{x}/{y}.pbf'],
      minzoom: CANOPY_MIN_ZOOM,
      maxzoom: 12,
    });
  });
});

describe('viewSources', () => {
  it('reads LiDAR-depth terrain, and no canopy, outside the topo view', () => {
    expect(viewSources('topo', {}, { canopy: true })).toEqual(tracknotesSources({}, { canopy: true }));
    for (const view of ['relief', 'vegetation'] as const) {
      const s = viewSources(view, {}, { canopy: true });
      expect(s.dem?.maxzoom).toBe(16);
      expect(s.canopy).toBeUndefined();
      expect(!!s.vegetation).toBe(view === 'vegetation');
    }
  });
});

describe('canopyAvailable', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: string) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status }))
    );

  it('asks the basemap host’s /health and trusts only sources.canopy.ok === true', async () => {
    answer(200, JSON.stringify({ ok: true, sources: { canopy: { ok: true } } }));
    expect(await canopyAvailable({ VITE_BASEMAP_TILE_URL: 'http://localhost:8787/' })).toBe(true);
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe('http://localhost:8787/health');

    answer(200, JSON.stringify({ ok: true, sources: { canopy: { ok: false } } }));
    expect(await canopyAvailable({})).toBe(false);
    answer(200, JSON.stringify({ ok: true, sources: { base: { ok: true } } }));
    expect(await canopyAvailable({})).toBe(false);
    answer(200, JSON.stringify({ ok: true, sources: { canopy: { ok: 'yes' } } }));
    expect(await canopyAvailable({})).toBe(false);
  });

  it('reads a 503’s body (the default archive is down, not necessarily the canopy)', async () => {
    answer(503, JSON.stringify({ ok: false, sources: { canopy: { ok: true } } }));
    expect(await canopyAvailable({})).toBe(true);
  });

  it('answers false on an error status, a body that is not JSON, a failed request or a timeout', async () => {
    answer(500, JSON.stringify({ sources: { canopy: { ok: true } } }));
    expect(await canopyAvailable({})).toBe(false);
    answer(200, '<html>not json</html>');
    expect(await canopyAvailable({})).toBe(false);
    answer(200, 'null');
    expect(await canopyAvailable({})).toBe(false);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    expect(await canopyAvailable({})).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
          )
      )
    );
    expect(await canopyAvailable({}, 10)).toBe(false);
  });
});

/** A stand-in for the GL layer `tracknotes-gl.ts` makes. */
interface FakeGl {
  options: Record<string, unknown>;
  styles: { name: string }[];
  on: (event: string, fn: () => void) => void;
  getMaplibreMap: () => { setStyle: (s: { name: string }) => void; on: () => void };
}

function fakeGlModule(): { load: () => Promise<{ maplibreGL: unknown }>; made: FakeGl[] } {
  const made: FakeGl[] = [];
  const load = () =>
    Promise.resolve({
      maplibreGL: (options: Record<string, unknown>) => {
        const gl: FakeGl = {
          options,
          styles: [],
          on: () => {},
          getMaplibreMap: () => ({ setStyle: s => gl.styles.push(s), on: () => {} }),
        };
        made.push(gl);
        return gl;
      },
    });
  return { load, made };
}

/** Just enough Leaflet to see which layers go on the map and which control is added. */
function fakeLeaflet() {
  const onMap = new Set<unknown>();
  const added: string[] = [];
  const controls: Record<string, unknown>[] = [];
  const handlers: Record<string, (e: { name: string }) => void> = {};
  const map = {
    on: (event: string, fn: (e: { name: string }) => void) => {
      handlers[event] = fn;
    },
    setMaxZoom: () => {},
    hasLayer: (l: unknown) => onMap.has(l),
    removeLayer: (l: unknown) => onMap.delete(l),
  } as unknown as Leaflet.Map;
  const lf = {
    tileLayer: (url: string) => {
      const layer = {
        url,
        addTo: () => {
          onMap.add(layer);
          added.push(url);
        },
      };
      return layer;
    },
    layerGroup: () => {
      const children = new Set<unknown>();
      const listeners: Record<string, () => void> = {};
      const group = {
        url: TRACKNOTES_MAP,
        children,
        on: (event: string, fn: () => void) => {
          listeners[event] = fn;
        },
        hasLayer: (l: unknown) => children.has(l),
        addLayer: (l: unknown) => children.add(l),
        removeLayer: (l: unknown) => children.delete(l),
        addTo: () => {
          onMap.add(group);
          added.push(TRACKNOTES_MAP);
          listeners.add?.();
        },
      };
      return group;
    },
    Control: class {
      addTo() {}
      remove() {}
    },
    control: {
      layers: (bases: Record<string, unknown>) => {
        const control = {
          addTo: () => {
            controls.push(bases);
            return control;
          },
          removeLayer: () => control,
        };
        return control;
      },
    },
  } as unknown as typeof Leaflet;
  return { lf, map, added, controls, handlers };
}

describe('addBaseLayers', () => {
  beforeEach(() => {
    localStorage.clear();
    // jsdom has no WebGL; pretend the browser does.
    vi.stubGlobal('WebGL2RenderingContext', class {});
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      getExtension: () => null,
    } as unknown as RenderingContext);
    // The canopy health check: no tile worker in tests.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('no network in tests')));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    applyTheme('light');
  });

  it('starts on the Tracknotes map, with OpenTopoMap offered, outside New Zealand', async () => {
    const f = fakeLeaflet();
    const gl = fakeGlModule();
    addBaseLayers(f.lf, f.map, { newZealand: false, loadGl: gl.load as never });
    expect(f.added).toEqual([TRACKNOTES_MAP]);
    expect(Object.keys(f.controls[0])).toEqual([TRACKNOTES_MAP, LIDAR_RELIEF, OPEN_TOPO_MAP]);
    await vi.waitFor(() => expect(gl.made).toHaveLength(1));
    expect(JSON.stringify(gl.made[0].options.attributionControl)).toContain('OpenStreetMap');
    expect((gl.made[0].options.style as { name: string }).name).toBe('Tracknotes canopy topo');
  });

  it('offers NZ Topo50 in New Zealand', () => {
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: true, loadGl: fakeGlModule().load as never });
    expect(f.added).toEqual([TRACKNOTES_MAP]);
    expect(Object.keys(f.controls[0])).toEqual([TRACKNOTES_MAP, LIDAR_RELIEF, OPEN_TOPO_MAP, NZ_TOPO_50]);
    expect((f.controls[0][NZ_TOPO_50] as { url: string }).url).toMatch(
      /^https:\/\/tiles-\{s\}\.data-cdn\.linz\.govt\.nz\/services;key=\w+\/tiles\/v4\/layer=50767\/EPSG:3857\/\{z\}\/\{x\}\/\{y\}\.png$/
    );
  });

  it('offers vegetation only in Australia, credited, and never asks about canopy for it', async () => {
    localStorage.setItem(BASE_LAYER_KEY, VEGETATION);
    const away = fakeLeaflet();
    addBaseLayers(away.lf, away.map, { newZealand: false, loadGl: fakeGlModule().load as never });
    expect(Object.keys(away.controls[0])).not.toContain(VEGETATION);

    const f = fakeLeaflet();
    const gl = fakeGlModule();
    const checkCanopy = vi.fn(async () => true);
    addBaseLayers(f.lf, f.map, { newZealand: false, australia: true, loadGl: gl.load as never, checkCanopy });
    expect(Object.keys(f.controls[0])).toEqual([TRACKNOTES_MAP, LIDAR_RELIEF, VEGETATION, OPEN_TOPO_MAP]);
    await vi.waitFor(() => expect(gl.made).toHaveLength(1));
    expect((gl.made[0].options.style as { name: string }).name).toBe('Tracknotes vegetation day');
    expect(JSON.stringify(gl.made[0].options.attributionControl)).toContain('Digital Earth Australia');
    expect(checkCanopy).not.toHaveBeenCalled();
  });

  it('offers the bush map only on a trail with an area, reading the uploaded tiles', async () => {
    localStorage.setItem(NZ_BASE_LAYER_KEY, BUSH_MAP);
    const other = fakeLeaflet();
    addBaseLayers(other.lf, other.map, { newZealand: true, trailId: 'nowhere', loadGl: fakeGlModule().load as never });
    expect(Object.keys(other.controls[0])).not.toContain(BUSH_MAP);

    const f = fakeLeaflet();
    const gl = fakeGlModule();
    addBaseLayers(f.lf, f.map, { newZealand: true, trailId: 'abel_tasman', loadGl: gl.load as never });
    await vi.waitFor(() => expect(gl.made).toHaveLength(1));
    const style = gl.made[0].options.style as { name: string; sources: { bush: { tiles: string[] } } };
    expect(style.name).toBe('Tracknotes bush day');
    expect(style.sources.bush.tiles[0]).toMatch(
      /^https:\/\/data\.tracknotes\.info\/bush\/abel-tasman-torrent-bay\/\w+\/\{z\}\/\{x\}\/\{y\}\.pbf$/
    );
    expect(JSON.stringify(gl.made[0].options.attributionControl)).toContain('Tasman District Council');
  });

  it('remembers the hiker’s pick, per kind of trail', () => {
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: true, loadGl: fakeGlModule().load as never });
    f.handlers.baselayerchange({ name: NZ_TOPO_50 });
    expect(localStorage.getItem(NZ_BASE_LAYER_KEY)).toBe(NZ_TOPO_50);

    const g = fakeLeaflet();
    addBaseLayers(g.lf, g.map, { newZealand: true, loadGl: fakeGlModule().load as never });
    expect(g.added[0]).toContain('data-cdn.linz.govt.nz');

    // Elsewhere the NZ pick does not apply.
    const h = fakeLeaflet();
    addBaseLayers(h.lf, h.map, { newZealand: false, loadGl: fakeGlModule().load as never });
    expect(h.added).toEqual([TRACKNOTES_MAP]);
    h.handlers.baselayerchange({ name: OPEN_TOPO_MAP });
    expect(localStorage.getItem(BASE_LAYER_KEY)).toBe(OPEN_TOPO_MAP);
    const k = fakeLeaflet();
    addBaseLayers(k.lf, k.map, { newZealand: false, loadGl: fakeGlModule().load as never });
    expect(k.added[0]).toContain('opentopomap.org');
  });

  it('falls back to the default for a stored name it does not offer', () => {
    localStorage.setItem(BASE_LAYER_KEY, NZ_TOPO_50);
    localStorage.setItem(NZ_BASE_LAYER_KEY, 'toString');
    for (const newZealand of [false, true]) {
      const f = fakeLeaflet();
      addBaseLayers(f.lf, f.map, { newZealand, loadGl: fakeGlModule().load as never });
      expect(f.added).toEqual([TRACKNOTES_MAP]);
    }
  });

  it('follows the site theme without rebuilding the map', async () => {
    applyTheme('dark');
    const f = fakeLeaflet();
    const gl = fakeGlModule();
    addBaseLayers(f.lf, f.map, { newZealand: false, loadGl: gl.load as never });
    await vi.waitFor(() => expect(gl.made).toHaveLength(1));
    expect((gl.made[0].options.style as { name: string }).name).toBe('Tracknotes night');
    applyTheme('light');
    expect(gl.made[0].styles.map(s => s.name)).toEqual(['Tracknotes canopy topo']);
    expect((gl.made[0].options.style as { name: string }).name).toBe('Tracknotes canopy topo');
    expect(gl.made).toHaveLength(1);
  });

  it('offers only the raster maps without WebGL 2', () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: false, loadGl: fakeGlModule().load as never });
    expect(f.added[0]).toContain('opentopomap.org');
    expect(Object.keys(f.controls[0])).toEqual([OPEN_TOPO_MAP]);
  });

  it('falls back to OpenTopoMap when MapLibre will not load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: false, loadGl: () => Promise.reject(new Error('offline')) });
    await vi.waitFor(() => expect(f.added).toHaveLength(2));
    expect(f.added[1]).toContain('opentopomap.org');
  });

  it('falls back to OpenTopoMap when the MapLibre worker will not load, but not for a failed tile', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lf = RealLeaflet as unknown as typeof Leaflet;
    const el = document.createElement('div');
    document.body.append(el);
    const map = lf.map(el).setView([-41.7, 145.95], 12);
    let onError: ((event: { error: Error }) => void) | null = null;
    const FakeGlLayer = lf.Layer.extend({
      onAdd() {},
      onRemove() {},
      getMaplibreMap: () => ({
        setStyle: () => {},
        on: (_type: string, listener: typeof onError) => {
          onError = listener;
        },
      }),
    });
    let made: Leaflet.Layer | null = null;
    addBaseLayers(lf, map, {
      newZealand: false,
      loadGl: async () => ({ maplibreGL: () => (made = new FakeGlLayer()) }) as never,
      checkCanopy: async () => false,
    });
    await vi.waitFor(() => expect(onError).not.toBeNull());
    const hasRaster = () => {
      let found = false;
      map.eachLayer(l => (found ||= l instanceof lf.TileLayer));
      return found;
    };

    onError!({ error: new Error('AJAXError: Failed to fetch (0)') });
    await Promise.resolve();
    expect(map.hasLayer(made!)).toBe(true);
    expect(hasRaster()).toBe(false);

    onError!({ error: new Error('Worker failed to load. Check that the worker URL is correct.') });
    await vi.waitFor(() => expect(hasRaster()).toBe(true));
    expect(map.hasLayer(made!)).toBe(false);
    map.remove();
    el.remove();
  });

  it('draws the canopy only when the health check finds it', async () => {
    const withCanopy = fakeGlModule();
    const f = fakeLeaflet();
    addBaseLayers(f.lf, f.map, { newZealand: false, loadGl: withCanopy.load as never, checkCanopy: async () => true });
    await vi.waitFor(() => expect(withCanopy.made).toHaveLength(1));
    const style = withCanopy.made[0].options.style as { sources: Record<string, unknown> };
    expect(Object.keys(style.sources)).toContain('canopy');
    expect(JSON.stringify(withCanopy.made[0].options.attributionControl)).toContain('Tree canopy');

    const without = fakeGlModule();
    const g = fakeLeaflet();
    addBaseLayers(g.lf, g.map, { newZealand: false, loadGl: without.load as never, checkCanopy: async () => false });
    await vi.waitFor(() => expect(without.made).toHaveLength(1));
    expect(Object.keys((without.made[0].options.style as { sources: object }).sources)).not.toContain('canopy');
    expect(JSON.stringify(without.made[0].options.attributionControl)).not.toContain('Tree canopy');
  });

  it('cleans up after a GL map that throws in onAdd, so panning and zooming still work', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const lf = RealLeaflet as unknown as typeof Leaflet;
    const el = document.createElement('div');
    document.body.append(el);
    const map = lf.map(el).setView([-41.7, 145.95], 12);

    // Shaped like @maplibre/maplibre-gl-leaflet's layer: move/zoom handlers
    // that need the GL map, an onAdd whose `new maplibregl.Map` throws, and
    // an onRemove that calls the (missing) GL map's remove().
    const FakeGlLayer = lf.Layer.extend({
      getEvents() {
        return { move: this._update, zoomend: this._update };
      },
      _update(this: { _glMap: { resize: () => void } }) {
        this._glMap.resize();
      },
      onAdd(this: { _container: HTMLElement }, m: Leaflet.Map) {
        this._container = document.createElement('div');
        m.getPane('tilePane')!.append(this._container);
        throw new Error('Failed to initialize WebGL');
      },
      onRemove(this: { _glMap: { remove: () => void } }) {
        this._glMap.remove();
      },
      getMaplibreMap() {
        return undefined;
      },
    });
    let made: Leaflet.Layer | null = null;
    addBaseLayers(lf, map, {
      newZealand: false,
      loadGl: async () => ({ maplibreGL: () => (made = new FakeGlLayer()) }) as never,
      checkCanopy: async () => false,
    });

    // It falls back to OpenTopoMap and the GL layer is gone, container and all.
    await vi.waitFor(() => {
      let tiles = false;
      map.eachLayer(l => (tiles ||= l instanceof lf.TileLayer));
      expect(tiles).toBe(true);
    });
    expect(made).not.toBeNull();
    expect(map.hasLayer(made!)).toBe(false);
    expect(map.getPane('tilePane')!.querySelector(':scope > div:not(.leaflet-layer)')).toBeNull();
    expect(() => {
      map.fire('move');
      map.fire('zoomend');
    }).not.toThrow();
    map.remove();
    el.remove();
  });
});
