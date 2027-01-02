import { CANOPY_LAYER_IDS, CONTOUR_LAYER_IDS, ONLINE_GLYPHS } from '@lib/basemap-style';
import { DEFAULT_BASEMAP_TILE_URL, getOnlineMapStyle } from '../online-style-service';

type Style = {
  name: string;
  glyphs: string;
  sources: Record<string, { tiles?: string[]; minzoom?: number; maxzoom?: number; type: string }>;
  layers: { id: string; type: string; source?: string; paint?: Record<string, unknown> }[];
};

const CONTOUR_URL = 'https://contours.example.net';
const BASEMAP_URL = 'https://tiles.example.org';

/** Per-worker /health bodies the fetch mock answers with (null = network error). */
let health: Record<string, { status: number; body: unknown } | null>;

beforeEach(() => {
  process.env.EXPO_PUBLIC_CONTOUR_TILE_URL = CONTOUR_URL;
  process.env.EXPO_PUBLIC_BASEMAP_TILE_URL = BASEMAP_URL;
  health = {
    [CONTOUR_URL]: { status: 200, body: { ok: true, sources: { world: { ok: true } } } },
    [BASEMAP_URL]: {
      status: 200,
      body: { ok: true, sources: { base: { ok: true }, canopy: { ok: true } } },
    },
  };
  global.fetch = jest.fn().mockImplementation((url: string) => {
    const worker = url.replace(/\/health$/, '');
    const answer = health[worker];
    if (!url.endsWith('/health') || answer === undefined) {
      return Promise.reject(new Error(`unexpected fetch ${url}`));
    }
    if (answer === null) return Promise.reject(new Error('network down'));
    return Promise.resolve({
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: () => Promise.resolve(answer.body),
    });
  });
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  delete process.env.EXPO_PUBLIC_CONTOUR_TILE_URL;
  delete process.env.EXPO_PUBLIC_BASEMAP_TILE_URL;
  jest.restoreAllMocks();
});

const style = async (theme?: 'light' | 'dark') => (await getOnlineMapStyle(theme)) as Style;
const layerIds = (s: Style) => s.layers.map((l) => l.id);

describe('getOnlineMapStyle', () => {
  it('builds the Tracknotes basemap over the app tile worker, without fetching a style', async () => {
    const s = await style();
    expect(s.name).toBe('Tracknotes canopy topo');
    expect(s.sources.base).toEqual({
      type: 'vector',
      tiles: [`${BASEMAP_URL}/base/{z}/{x}/{y}.pbf`],
      minzoom: 0,
      maxzoom: 15,
    });
    expect(s.glyphs).toBe(ONLINE_GLYPHS);
    // Only the two health checks: the style is built, not downloaded.
    expect((global.fetch as jest.Mock).mock.calls.map(([u]) => u).sort()).toEqual([
      `${CONTOUR_URL}/health`,
      `${BASEMAP_URL}/health`,
    ]);
  });

  it('draws contours, canopy and relief when their sources are healthy', async () => {
    const s = await style();
    expect(s.sources.contour).toEqual({
      type: 'vector',
      tiles: [`${CONTOUR_URL}/world/{z}/{x}/{y}.pbf`],
      minzoom: 9,
      maxzoom: 15,
    });
    expect(s.sources.canopy).toEqual({
      type: 'vector',
      tiles: [`${BASEMAP_URL}/canopy/{z}/{x}/{y}.pbf`],
      minzoom: 8,
      maxzoom: 12,
    });
    expect(s.sources.dem.type).toBe('raster-dem');
    for (const id of [...CONTOUR_LAYER_IDS, ...CANOPY_LAYER_IDS, 'hillshade']) {
      expect(layerIds(s)).toContain(id);
    }
  });

  it('is the night map in the dark theme: same layers, other paint', async () => {
    const light = await style('light');
    const dark = await style('dark');
    expect(dark.name).toBe('Tracknotes night');
    expect(layerIds(dark)).toEqual(layerIds(light));
    const ground = (s: Style) => s.layers.find((l) => l.id === 'background')!.paint;
    expect(ground(dark)).not.toEqual(ground(light));
  });

  it.each([
    ['answers 500', { status: 500, body: {} }],
    ['is unreachable', null],
    ['does not list canopy', { status: 200, body: { ok: true, sources: { base: { ok: true } } } }],
    [
      'reports the canopy archive missing',
      {
        status: 503,
        body: { ok: true, sources: { base: { ok: true }, canopy: { ok: false } } },
      },
    ],
  ])('leaves canopy out, quietly, when the app worker %s', async (_, answer) => {
    health[BASEMAP_URL] = answer;
    const s = await style();
    expect(s.sources.canopy).toBeUndefined();
    expect(layerIds(s).filter((id) => CANOPY_LAYER_IDS.includes(id))).toEqual([]);
    // The basemap itself does not depend on the health check.
    expect(s.sources.base).toBeDefined();
    expect(layerIds(s)).toContain('forest-fallback');
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringMatching(/canopy/i));
  });

  it('reads a 503 body: the per-source health decides, not the top-level status', async () => {
    health[CONTOUR_URL] = {
      status: 503,
      body: { ok: false, sources: { contours: { ok: false }, world: { ok: true } } },
    };
    expect((await style()).sources.contour).toBeDefined();
  });

  it('leaves contours out when their worker is unhealthy, and says so', async () => {
    health[CONTOUR_URL] = { status: 200, body: { ok: true, sources: { world: { ok: false } } } };
    const s = await style();
    expect(s.sources.contour).toBeUndefined();
    expect(layerIds(s).filter((id) => id.startsWith('contour'))).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/Contours disabled/));
  });

  it('builds without contours when no contour URL is configured', async () => {
    delete process.env.EXPO_PUBLIC_CONTOUR_TILE_URL;
    const s = await style();
    expect(s.sources.contour).toBeUndefined();
    expect(global.fetch).not.toHaveBeenCalledWith(`${CONTOUR_URL}/health`, expect.anything());
  });

  it('falls back to the production tile worker when no basemap URL is configured', async () => {
    delete process.env.EXPO_PUBLIC_BASEMAP_TILE_URL;
    health[DEFAULT_BASEMAP_TILE_URL] = health[BASEMAP_URL];
    const s = await style();
    expect(s.sources.base.tiles).toEqual([`${DEFAULT_BASEMAP_TILE_URL}/base/{z}/{x}/{y}.pbf`]);
    expect(s.sources.canopy?.tiles).toEqual([`${DEFAULT_BASEMAP_TILE_URL}/canopy/{z}/{x}/{y}.pbf`]);
  });

  it('trims a trailing slash from the configured URLs', async () => {
    process.env.EXPO_PUBLIC_BASEMAP_TILE_URL = `${BASEMAP_URL}/`;
    process.env.EXPO_PUBLIC_CONTOUR_TILE_URL = `${CONTOUR_URL}/`;
    const s = await style();
    expect(s.sources.base.tiles).toEqual([`${BASEMAP_URL}/base/{z}/{x}/{y}.pbf`]);
    expect(s.sources.contour?.tiles).toEqual([`${CONTOUR_URL}/world/{z}/{x}/{y}.pbf`]);
  });

  it('labels in the fonts the online glyph server serves', async () => {
    const s = await style();
    const fonts = new Set(
      s.layers
        .filter((l) => l.type === 'symbol')
        .flatMap(
          (l) =>
            ((l as { layout?: { 'text-font'?: string[] } }).layout?.['text-font'] ??
              []) as string[],
        ),
    );
    expect([...fonts].every((f) => f.startsWith('Noto Sans '))).toBe(true);
  });
});

describe('getOnlineMapStyle views', () => {
  it('draws LiDAR relief at full depth, with no canopy and no canopy health check', async () => {
    const s = (await getOnlineMapStyle('light', 'relief')) as Style;
    expect(s.name).toBe('Tracknotes relief day');
    expect(s.sources.dem.maxzoom).toBe(16);
    expect(Object.keys(s.sources).sort()).toEqual(['base', 'contour', 'dem']);
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  it('draws the bush map of the guide’s area, and none on a guide without one', async () => {
    const s = (await getOnlineMapStyle('light', 'bush', 'abel_tasman')) as Style;
    expect(s.sources.bush.tiles?.[0]).toBe(
      'https://data.tracknotes.info/bush/abel-tasman-torrent-bay/2ccc5742ad9e/{z}/{x}/{y}.pbf',
    );
    expect(layerIds(s)).toContain('bush-cliff');
    const none = (await getOnlineMapStyle('light', 'bush', 'nowhere')) as Style;
    expect(none.sources.bush).toBeUndefined();
  });

  it('draws the vegetation raster under the relief shading', async () => {
    const s = (await getOnlineMapStyle('dark', 'vegetation')) as Style;
    expect(s.sources.vegetation.tiles?.[0]).toContain('ows.dea.ga.gov.au');
    expect(layerIds(s).indexOf('vegetation')).toBeLessThan(layerIds(s).indexOf('hillshade'));
  });
});

describe('getOnlineMapStyle with NZ Topo50', () => {
  it('draws Topo50 over Liberty’s background, with no contours and no contour health check', async () => {
    const style = (await getOnlineMapStyle('light', 'nz-topo50')) as {
      sources: Record<string, unknown>;
      layers: { id: string; type?: string }[];
      glyphs?: string;
    };

    expect(style.layers.map((l) => l.id)).toEqual(['background', 'nz-topo50']);
    expect(Object.keys(style.sources)).toEqual(['nz-topo50']);
    expect(global.fetch).not.toHaveBeenCalledWith(`${CONTOUR_URL}/health`, expect.anything());
  });

  it('repaints the background for the dark theme but dims Topo50 only a little', async () => {
    const style = (await getOnlineMapStyle('dark', 'nz-topo50')) as {
      layers: { id: string; paint?: Record<string, unknown> }[];
    };
    const background = style.layers.find((l) => l.id === 'background')!;
    expect(background.paint?.['background-color']).not.toBe('#f8f4f0');
    const topo = style.layers.find((l) => l.id === 'nz-topo50')!;
    expect(topo.paint).toEqual({ 'raster-brightness-max': 0.8 });
  });

  it('leaves the default map as it was', async () => {
    const style = (await getOnlineMapStyle('light', 'default')) as {
      sources: Record<string, unknown>;
    };
    expect(style.sources['nz-topo50']).toBeUndefined();
    expect(style.sources.contour).toBeDefined();
  });
});
