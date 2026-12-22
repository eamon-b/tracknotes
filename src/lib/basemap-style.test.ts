import { describe, expect, it } from 'vitest';
import {
  buildBasemapStyle,
  BUSH_CLASSES,
  BUSH_INK,
  basemapAttribution,
  CANOPY_CLASSES,
  CANOPY_LAYER_IDS,
  CANOPY_MIN_ZOOM,
  CONTOUR_LAYER_IDS,
  LIDAR_DEM,
  MAPTERHORN_DEM,
  ONLINE_FONTS,
  ONLINE_GLYPHS,
  type BasemapSources,
  type BasemapTheme,
} from './basemap-style';

const vector = (url: string) => ({ type: 'vector', tiles: [url], maxzoom: 15 });
const ALL: BasemapSources = {
  base: vector('https://example.test/base/{z}/{x}/{y}.pbf'),
  contour: vector('https://example.test/world/{z}/{x}/{y}.pbf'),
  canopy: vector('https://example.test/canopy/{z}/{x}/{y}.pbf'),
  dem: MAPTERHORN_DEM,
};
const build = (theme: BasemapTheme, sources: BasemapSources = ALL) =>
  buildBasemapStyle({ theme, sources, glyphs: ONLINE_GLYPHS, fonts: ONLINE_FONTS });

/** First zoom each contour interval exists in the tiles (CONTOUR_TIERS). */
function tierZoom(elevation: number): number {
  if (elevation % 100 === 0) return 9;
  if (elevation % 50 === 0) return 10;
  if (elevation % 20 === 0) return 12;
  return 13;
}

describe('buildBasemapStyle views', () => {
  const sources = { ...ALL, dem: LIDAR_DEM, vegetation: { type: 'raster', tiles: ['https://example.test/veg'] } };
  const view = (v?: 'topo' | 'relief' | 'vegetation') =>
    buildBasemapStyle({ theme: 'light', view: v, sources, glyphs: ONLINE_GLYPHS, fonts: ONLINE_FONTS });
  const ids = (v?: 'topo' | 'relief' | 'vegetation') => view(v).layers.map(l => l.id);

  it('is the topo unless asked, with no vegetation raster', () => {
    expect(view()).toEqual(view('topo'));
    expect(ids()).toContain('canopy');
    expect(ids()).not.toContain('vegetation');
    expect(view().sources.vegetation).toBeUndefined();
  });

  it('relief: no land cover or fine contours, but the water, paths and 100 m lines', () => {
    const relief = ids('relief');
    for (const id of ['canopy', 'forest-fallback', 'landuse-scrub', 'contour-10', 'contour-20', 'vegetation'])
      expect(relief).not.toContain(id);
    expect(relief).toEqual(expect.arrayContaining(['hillshade', 'water', 'road-path', 'contour-100', 'cliff']));
    expect(view('relief').sources.canopy).toBeUndefined();
  });

  it('bush: thickness under the shading, cliffs and boulders over it, its own contours only', () => {
    const bush = { type: 'vector', tiles: ['https://example.test/bush'], attribution: 'Survey' };
    const style = buildBasemapStyle({
      theme: 'light',
      view: 'bush',
      sources: { ...sources, bush },
      glyphs: '',
      fonts: ONLINE_FONTS,
    });
    const order = style.layers.map(l => l.id);
    expect(order.indexOf('bush-vegetation')).toBeLessThan(order.indexOf('hillshade'));
    expect(order.indexOf('hillshade')).toBeLessThan(order.indexOf('bush-cliff'));
    expect(order).toEqual(expect.arrayContaining(['bush-contour', 'bush-boulder', 'water', 'road-path']));
    for (const id of ['canopy', 'forest-fallback', 'contour-20', 'contour-100', 'contour-label', 'vegetation'])
      expect(order).not.toContain(id);
    expect(basemapAttribution({ ...sources, bush })).toContain('Survey');
    expect(view('relief').layers.some(l => l.id.startsWith('bush-'))).toBe(false);
  });

  it('bush: in both themes each thicker class is clearly darker, and rock is darker than all of them', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map(i => {
        const v = parseInt(hex.slice(i, i + 2), 16) / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => (luminance(a) + 0.05) / (luminance(b) + 0.05);
    for (const theme of ['light', 'dark'] as const) {
      const forest = BUSH_CLASSES.slice(1).map(k => k[theme]);
      for (let i = 1; i < forest.length; i++) expect(contrast(forest[i - 1], forest[i])).toBeGreaterThan(1.2);
      for (const ground of [...forest, BUSH_INK[theme].ground])
        expect(contrast(ground, BUSH_INK[theme].rock)).toBeGreaterThan(2.5);
    }
  });

  it('vegetation: the raster is the only land cover, under the shading', () => {
    const veg = ids('vegetation');
    expect(veg.indexOf('vegetation')).toBeGreaterThan(veg.indexOf('background'));
    expect(veg.indexOf('vegetation')).toBeLessThan(veg.indexOf('hillshade'));
    expect(veg.filter(id => /canopy|forest|landuse/.test(id))).toEqual([]);
  });
});

describe('buildBasemapStyle', () => {
  for (const theme of ['light', 'dark'] as const) {
    it(`${theme}: every layer names a source the style declares, and ids are unique`, () => {
      const style = build(theme);
      const ids = style.layers.map(l => l.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const layer of style.layers) {
        if (layer.type !== 'background') expect(style.sources[layer.source!], layer.id).toBeDefined();
      }
    });
  }

  it('leaves out the layers of a source it is not given', () => {
    const style = build('light', { base: ALL.base });
    expect(Object.keys(style.sources)).toEqual(['base']);
    expect(style.layers.every(l => l.type === 'background' || l.source === 'base')).toBe(true);
    expect(style.layers.some(l => l.type === 'hillshade')).toBe(false);
  });

  it('draws the canopy mask under the land-use fills and the canopy above them', () => {
    const ids = build('light').layers.map(l => l.id);
    expect(ids.indexOf('forest-fallback')).toBeLessThan(ids.indexOf('canopy-mask'));
    expect(ids.indexOf('canopy-mask')).toBeLessThan(ids.indexOf('landuse-scrub'));
    expect(ids.indexOf('landuse-scrub')).toBeLessThan(ids.indexOf('canopy'));
    expect(ids.indexOf('canopy')).toBeLessThan(ids.indexOf('hillshade'));
    for (const id of CANOPY_LAYER_IDS) expect(ids).toContain(id);
  });

  it('starts no contour layer before its interval exists in the tiles', () => {
    const style = build('light');
    const contourLayers = style.layers.filter(l => l.source === 'contour');
    expect(contourLayers.map(l => l.id).sort()).toEqual([...CONTOUR_LAYER_IDS].sort());
    // The levels each layer draws, sampled over 0–3000 m, start at its minzoom or later.
    const levels: Record<string, (e: number) => boolean> = {
      'contour-10': e => e % 10 === 0 && e % 20 !== 0,
      'contour-20': e => e % 20 === 0 && e % 100 !== 0,
      'contour-50': e => e % 50 === 0 && e % 100 !== 0,
      'contour-100': e => e % 100 === 0 && e % 500 !== 0,
      'contour-500': e => e % 500 === 0,
      'contour-label': e => e % 100 === 0,
      'contour-label-50': e => e % 100 === 50,
    };
    for (const layer of contourLayers) {
      for (let e = 10; e <= 3000; e += 10) {
        if (levels[layer.id](e)) expect(layer.minzoom!, `${layer.id} ${e} m`).toBeGreaterThanOrEqual(tierZoom(e));
      }
    }
  });

  it('draws one minor interval at a time below z14, coarser further out', () => {
    const layers = build('light').layers;
    const drawnAt = (zoom: number) =>
      ['contour-10', 'contour-20', 'contour-50'].filter(id => {
        const l = layers.find(x => x.id === id)!;
        return zoom >= (l.minzoom ?? 0) && zoom < (l.maxzoom ?? 24);
      });
    expect(drawnAt(10)).toEqual([]);
    expect(drawnAt(11)).toEqual(['contour-50']);
    expect(drawnAt(12.9)).toEqual(['contour-50']);
    expect(drawnAt(13)).toEqual(['contour-20']);
    expect(drawnAt(14)).toEqual(['contour-10', 'contour-20']);
  });

  it('names lakes from the point features: the water polygons carry no name', () => {
    const label = build('light').layers.find(l => l.id === 'water-label')!;
    expect(JSON.stringify(label.filter)).toContain('["==",["geometry-type"],"Point"]');
  });

  it('gives every name label the English name where the local one is not in Latin letters', () => {
    const names = build('light').layers.filter(
      l => l.type === 'symbol' && l.source === 'base' && l.id !== 'spot-height'
    );
    expect(names.length).toBeGreaterThan(5);
    for (const l of names) expect(JSON.stringify(l.layout!['text-field']), l.id).toContain('name:en');
  });

  it('draws each kind of place in one layer only', () => {
    const layers = build('light').layers;
    for (const id of ['place', 'place-minor']) {
      const filter = JSON.stringify(layers.find(l => l.id === id)!.filter);
      for (const kind of ['locality', 'farm', 'isolated_dwelling']) expect(filter).toContain(`"${kind}"`);
    }
    expect(JSON.stringify(layers.find(l => l.id === 'place')!.filter)).toContain('["!",["in",["get","kind_detail"]');
  });

  it('colours every canopy class differently, darker as cover rises, in both themes', () => {
    for (const theme of ['light', 'dark'] as const) {
      const canopy = build(theme).layers.find(l => l.id === 'canopy')!;
      const match = canopy.paint!['fill-color'] as unknown[];
      const colours = [match[3], match[5], match[7], match[9], match[10]] as string[];
      expect(new Set(colours).size).toBe(5);
      if (theme === 'light') {
        const lightness = colours.map(
          c => parseInt(c.slice(1, 3), 16) + parseInt(c.slice(3, 5), 16) + parseInt(c.slice(5, 7), 16)
        );
        expect([...lightness].sort((a, b) => b - a)).toEqual(lightness);
      }
    }
  });

  it('uses the fonts it is given for every label', () => {
    const fonts = { regular: ['Open Sans Regular'], bold: ['Open Sans Regular'], italic: ['Open Sans Regular'] };
    const style = buildBasemapStyle({
      theme: 'dark',
      sources: ALL,
      glyphs: 'file:///fonts/{fontstack}/{range}.pbf',
      fonts,
    });
    for (const l of style.layers.filter(l => l.type === 'symbol'))
      expect(l.layout!['text-font'], l.id).toEqual(['Open Sans Regular']);
    expect(style.glyphs).toBe('file:///fonts/{fontstack}/{range}.pbf');
  });
});

describe('CANOPY_CLASSES', () => {
  it('are contiguous from 15% to past 100%', () => {
    expect(CANOPY_CLASSES[0].min).toBe(15);
    for (let i = 1; i < CANOPY_CLASSES.length; i++) expect(CANOPY_CLASSES[i].min).toBe(CANOPY_CLASSES[i - 1].max);
    expect(CANOPY_CLASSES[CANOPY_CLASSES.length - 1].max).toBeGreaterThan(100);
    expect(CANOPY_CLASSES.map(k => k.c)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('basemapAttribution', () => {
  it('credits only the sources drawn', () => {
    expect(basemapAttribution({ base: ALL.base }).join(' ')).not.toMatch(/Copernicus|Hansen|Mapterhorn/);
    const all = basemapAttribution(ALL).join(' ');
    for (const name of ['OpenStreetMap', 'Copernicus', 'Hansen', 'Mapterhorn']) expect(all).toContain(name);
  });
});

describe('canopy zooms', () => {
  it('draws canopy and its mask only from CANOPY_MIN_ZOOM, where the forest fallback takes over below', () => {
    const style = build('light');
    for (const id of CANOPY_LAYER_IDS) expect(style.layers.find(l => l.id === id)!.minzoom).toBe(CANOPY_MIN_ZOOM);
  });
});
