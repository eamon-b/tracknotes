import {
  addTopo50Layer,
  addTopo50PackLayer,
  topo50PackLayerId,
  TOPO50_BRIGHTNESS_MAX,
  TOPO50_LAYER_ID,
  TOPO50_SOURCE_ID,
  topo50OnlineStyle,
} from '../nz-topo50-style';

type Layer = { id: string; type?: string; source?: string; paint?: Record<string, unknown> };
type Style = Record<string, unknown> & { sources: Record<string, unknown>; layers: Layer[] };

const liberty = (): Style => ({
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sprite: 'https://tiles.openfreemap.org/sprites/ofm_f384/ofm',
  sources: { openmaptiles: { type: 'vector', url: 'https://example.com/tiles.json' } },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#f8f4f0' } },
    { id: 'water', type: 'fill', source: 'openmaptiles' },
    { id: 'contour-index', type: 'line', source: 'contour' },
    { id: 'place_label', type: 'symbol', source: 'openmaptiles' },
  ],
});

describe('addTopo50Layer', () => {
  it('adds the LINZ raster source on all four subdomains, bounded to New Zealand', () => {
    const style = addTopo50Layer(liberty(), 'light');
    const source = style.sources[TOPO50_SOURCE_ID] as Record<string, unknown>;
    expect(source.type).toBe('raster');
    expect(source.tileSize).toBe(256);
    expect(source.tiles).toEqual(
      ['a', 'b', 'c', 'd'].map(
        (s) =>
          `https://tiles-${s}.data-cdn.linz.govt.nz/services;key=5516bfb8869b45e284a6a60b68e27eb3` +
          '/tiles/v4/layer=50767/EPSG:3857/{z}/{x}/{y}.png',
      ),
    );
    expect(source.bounds).toEqual([166, -48, 179, -34]);
    expect(source.maxzoom).toBe(16);
  });

  it('draws Topo50 above every base layer, the overlays being added after', () => {
    const style = addTopo50Layer(liberty(), 'light');
    const last = style.layers[style.layers.length - 1];
    expect(last).toMatchObject({ id: TOPO50_LAYER_ID, type: 'raster', source: TOPO50_SOURCE_ID });
  });

  it('prints the map as it is by day and dims it only a little at night', () => {
    const day = addTopo50Layer(liberty(), 'light').layers.at(-1)!;
    const night = addTopo50Layer(liberty(), 'dark').layers.at(-1)!;
    expect(day.paint).toEqual({ 'raster-brightness-max': 1 });
    expect(night.paint).toEqual({ 'raster-brightness-max': 0.8 });
    expect(TOPO50_BRIGHTNESS_MAX.dark).toBeGreaterThan(0.35); // not the relief dimming
  });
});

describe('topo50OnlineStyle', () => {
  it('keeps Liberty’s background, glyphs and sprite and nothing else of it', () => {
    const base = liberty();
    const style = topo50OnlineStyle(base, 'light');
    expect(style.layers.map((l) => l.id)).toEqual(['background', TOPO50_LAYER_ID]);
    expect(Object.keys(style.sources)).toEqual([TOPO50_SOURCE_ID]);
    expect(style.glyphs).toBe(base.glyphs);
    expect(style.sprite).toBe(base.sprite);
  });

  it('never touches the document it was given', () => {
    const base = liberty();
    const before = JSON.stringify(base);
    topo50OnlineStyle(base, 'dark');
    expect(JSON.stringify(base)).toBe(before);
  });
});

describe('Topo50 for downloaded section packs', () => {
  it('bounds an online layer to a section when asked, under its own id', () => {
    const style = addTopo50Layer(liberty(), 'light', {
      id: 'nz-topo50-south',
      bounds: { minLat: -47.4, maxLat: -40.4, minLon: 166.3, maxLon: 174.5 },
    });
    expect(style.sources['nz-topo50-south']).toMatchObject({
      type: 'raster',
      bounds: [166.3, -47.4, 174.5, -40.4],
    });
    expect(style.layers.at(-1)).toMatchObject({ id: 'nz-topo50-south', source: 'nz-topo50-south' });
  });

  it('adds a pack as a 256 px raster mbtiles source on top, dimmed at night', () => {
    const url = 'mbtiles:///docs/tiles/te_araroa.topo50-north/topo50-2.mbtiles';
    const style = addTopo50PackLayer(liberty(), 'dark', { section: 'north', url });
    const id = topo50PackLayerId('north');
    expect(id).toBe('nz-topo50-pack-north');
    expect(style.sources[id]).toEqual({
      type: 'raster',
      url,
      tileSize: 256,
      attribution: expect.stringMatching(/LINZ/),
    });
    const layer = style.layers.at(-1)!;
    expect(layer).toMatchObject({ id, type: 'raster', source: id });
    expect(layer.paint).toEqual({ 'raster-brightness-max': TOPO50_BRIGHTNESS_MAX.dark });
  });
});
