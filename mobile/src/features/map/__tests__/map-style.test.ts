import { nzTopo50Packs } from '@lib/nz-topo50';
import {
  effectiveBasemap,
  degradationMessage,
  fallbackMapStyle,
  isBasemapGeometryNoise,
  isOptionalTileLoadFailure,
  isTopo50TileLoadFailure,
  isRedownloadFixable,
  labelFontForSource,
  mapDegradation,
  mapInk,
  mapRemountKey,
  offeredBasemaps,
  planBaseMap,
  redownloadTargets,
  resolveStyleSource,
  topo50NotDownloadedHere,
  TRACK_DASH,
  TRACK_WIDTHS,
  trackColors,
  trackWidthExpression,
  type MapStyleResolution,
  type MapTheme,
} from '../map-style';

/** A healthy resolution, spread-overridden per case. */
const healthy: MapStyleResolution = {
  requested: 'offline',
  resolved: 'offline',
  contoursDropped: false,
  fallback: false,
};

/** Rough perceptual distance between two #rrggbb colors (0 = identical). */
function colorDistance(a: string, b: string): number {
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return Math.sqrt((r1 - r2) ** 2 + (g1 - g2) ** 2 + (b1 - b2) ** 2);
}

const THEMES: MapTheme[] = ['light', 'dark'];

/**
 * The lightest ground each theme's basemaps paint: the offline topo style's
 * earth fill. The online styles are the same (#f8f4f0) or darker (rgb(12,12,12)),
 * so contrast measured here is the worst case for that theme.
 */
const BASEMAP_GROUND: Record<MapTheme, string> = {
  light: '#F8F4F0',
  dark: '#14161A',
};

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** WCAG relative luminance of an #rrggbb color. */
function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #rrggbb colors (1 = identical). */
function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Hue angle in degrees (0-360) of an #rrggbb color. */
function hueDegrees(hex: string): number {
  const [r, g, b] = channels(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/** Smallest angle between two hues, in degrees (0-180). */
function hueDistance(a: string, b: string): number {
  const diff = Math.abs(hueDegrees(a) - hueDegrees(b)) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/** The [zoom, value, ...] stops of an `interpolate` expression, as pairs. */
function stopsOf(expr: unknown[]): [number, number][] {
  const tail = expr.slice(3) as number[];
  return tail.reduce<[number, number][]>((acc, v, i) => {
    if (i % 2 === 0) acc.push([v, tail[i + 1]]);
    return acc;
  }, []);
}

describe('resolveStyleSource', () => {
  it('uses offline tiles only when the pack is verified complete', () => {
    expect(resolveStyleSource('complete')).toBe('offline');
  });

  it('falls back to online for partial, absent, or unknown state', () => {
    expect(resolveStyleSource('partial')).toBe('online');
    expect(resolveStyleSource('absent')).toBe('online');
    expect(resolveStyleSource(undefined)).toBe('online');
  });

  it('goes online while an update rewrites a complete pack in place', () => {
    // An update keeps on-disk state at 'complete' the whole time; holding the
    // mbtiles open in MapLibre while they are overwritten can abort natively.
    expect(resolveStyleSource('complete', { downloading: true })).toBe('online');
    expect(resolveStyleSource('complete', { downloading: false })).toBe('offline');
  });

  it('returns to offline once the download finishes', () => {
    const during = resolveStyleSource('complete', { downloading: true });
    const after = resolveStyleSource('complete', { downloading: false });
    expect(during).toBe('online');
    expect(after).toBe('offline');
    // ...and the flip remounts the map onto the freshly written tiles.
    expect(mapRemountKey(during, 'light')).not.toBe(mapRemountKey(after, 'light'));
  });
});

describe('mapDegradation', () => {
  it('reports nothing when the map got what it asked for', () => {
    expect(mapDegradation(healthy)).toBeNull();
    expect(mapDegradation({ ...healthy, requested: 'online', resolved: 'online' })).toBeNull();
  });

  it('reports an offline request that fell back to the online basemap', () => {
    expect(mapDegradation({ ...healthy, resolved: 'online' })).toBe('offline-unavailable');
  });

  it('reports dropped contours on an otherwise offline map', () => {
    expect(mapDegradation({ ...healthy, contoursDropped: true })).toBe('contours-missing');
  });

  it('reports the bare fallback ahead of any other degradation', () => {
    expect(mapDegradation({ ...healthy, resolved: 'online', fallback: true })).toBe('no-basemap');
  });

  it('gives every degradation user-facing copy, and only offers a re-download that can help', () => {
    for (const d of ['no-basemap', 'offline-unavailable', 'contours-missing'] as const) {
      expect(degradationMessage(d).length).toBeGreaterThan(0);
    }
    expect(isRedownloadFixable('offline-unavailable')).toBe(true);
    expect(isRedownloadFixable('contours-missing')).toBe(true);
    // No tiles and no network: downloading again is not the fix.
    expect(isRedownloadFixable('no-basemap')).toBe(false);
  });
});

describe('mapRemountKey', () => {
  it('changes when the style source changes so the map remounts', () => {
    expect(mapRemountKey('online', 'light')).not.toBe(mapRemountKey('offline', 'light'));
  });

  it('changes when the theme changes, because light and dark are different style documents', () => {
    expect(mapRemountKey('offline', 'light')).not.toBe(mapRemountKey('offline', 'dark'));
    expect(mapRemountKey('online', 'light')).not.toBe(mapRemountKey('online', 'dark'));
  });

  it('is stable for a given source and theme', () => {
    expect(mapRemountKey('offline', 'dark')).toBe(mapRemountKey('offline', 'dark'));
  });

  it('flips as a download completes (online -> offline)', () => {
    const before = mapRemountKey(resolveStyleSource('partial'), 'light');
    const after = mapRemountKey(resolveStyleSource('complete'), 'light');
    expect(before).not.toBe(after);
  });
});

describe('labelFontForSource', () => {
  it('uses the bundled Open Sans for the offline map', () => {
    expect(labelFontForSource('offline')).toEqual(['Open Sans Regular']);
  });

  it('uses Noto Sans for the online map glyph server', () => {
    expect(labelFontForSource('online')).toEqual(['Noto Sans Regular']);
  });
});

describe('mapRemountKey and the background map', () => {
  it('remounts when the background map changes', () => {
    expect(mapRemountKey('online', 'light', 'nz-topo50')).not.toBe(
      mapRemountKey('online', 'light', 'default'),
    );
    expect(mapRemountKey('offline', 'dark', 'nz-topo50')).not.toBe(
      mapRemountKey('offline', 'dark'),
    );
  });

  it('treats an omitted background map as the default one', () => {
    expect(mapRemountKey('online', 'light')).toBe(mapRemountKey('online', 'light', 'default'));
  });
});

describe('isTopo50TileLoadFailure', () => {
  it('matches a Topo50 tile that did not load, and nothing else', () => {
    expect(
      isTopo50TileLoadFailure({
        level: 'error',
        message:
          'Failed to load tile 12/4033/2560=>12 for source nz-topo50: unable to resolve host',
      }),
    ).toBe(true);
    expect(
      isTopo50TileLoadFailure({
        level: 'error',
        message: 'Failed to load tile 12/4033/2560=>12 for source contour: 503',
      }),
    ).toBe(false);
    expect(isTopo50TileLoadFailure({ level: 'error', message: 'Network unreachable' })).toBe(false);
  });
});

describe('isOptionalTileLoadFailure', () => {
  it.each(['contour', 'canopy', 'dem'])('matches a failed %s tile log', (source) => {
    expect(
      isOptionalTileLoadFailure({
        level: 'warning',
        message: `Failed to load tile from source ${source}`,
      }),
    ).toBe(true);
  });

  it('ignores unrelated failures and other sources', () => {
    expect(isOptionalTileLoadFailure({ level: 'error', message: 'Network unreachable' })).toBe(
      false,
    );
    expect(
      isOptionalTileLoadFailure({
        level: 'warning',
        message: 'Failed to load tile from source base',
      }),
    ).toBe(false);
  });
});

describe('isBasemapGeometryNoise', () => {
  // MapLibre RN 10 spelled the level 'warning'; v11's LogManager spells it
  // 'warn'. Both must match or the noise filter silently stops firing.
  it.each(['warn', 'warning'])('matches the %s-level basemap geometry warning', (level) => {
    expect(isBasemapGeometryNoise({ level, message: 'Invalid geometry in line layer foo' })).toBe(
      true,
    );
  });

  it('leaves other warnings alone', () => {
    expect(isBasemapGeometryNoise({ level: 'warn', message: 'Something else' })).toBe(false);
    expect(
      isBasemapGeometryNoise({ level: 'error', message: 'Invalid geometry in line layer foo' }),
    ).toBe(false);
  });
});

describe('track cartography', () => {
  it.each(THEMES)('paints the three track classes in clearly different hues (%s)', (theme) => {
    // The regression this guards: alternates used to be painted one brand-ramp
    // step from the main track's green, so they read as absent from the map.
    // 120 is comfortably beyond "different shade of the same colour".
    const track = trackColors(theme);
    expect(colorDistance(track.main, track.alternate)).toBeGreaterThan(120);
    expect(colorDistance(track.main, track.sideTrip)).toBeGreaterThan(120);
    expect(colorDistance(track.alternate, track.sideTrip)).toBeGreaterThan(120);
  });

  it.each(THEMES)('keeps every track class legible against the %s basemap ground', (theme) => {
    // The dark-mode regression this guards: the light palette's violet and teal
    // sit at roughly the luminance of a dark basemap, so a dark map painted with
    // them loses its alternates and side trips entirely. Grounds are the lightest
    // each theme uses (offline #F8F4F0 / #14161A), so this is the tighter test.
    const track = trackColors(theme);
    for (const key of ['main', 'alternate', 'sideTrip'] as const) {
      expect(contrastRatio(track[key], BASEMAP_GROUND[theme])).toBeGreaterThan(3.5);
    }
  });

  it('keeps a class recognisable across themes: same hue family, different value', () => {
    // A violet line means "alternate" in either theme — the dark palette lifts
    // the value, it does not reassign the hue budget.
    for (const key of ['main', 'alternate', 'sideTrip'] as const) {
      const light = trackColors('light')[key];
      const dark = trackColors('dark')[key];
      expect(hueDistance(light, dark)).toBeLessThan(35);
      expect(luminance(dark)).toBeGreaterThan(luminance(light));
    }
  });

  it('distinguishes the classes by stroke as well as colour', () => {
    // Main is solid (no dash entry at all); the two variant classes dash
    // differently, so the classes survive greyscale / colour-blind viewing.
    expect(TRACK_DASH).not.toHaveProperty('main');
    expect(TRACK_DASH.alternate).not.toEqual(TRACK_DASH.sideTrip);
    for (const dash of [TRACK_DASH.alternate, TRACK_DASH.sideTrip]) {
      expect(dash).toHaveLength(2);
      expect(dash.every((n) => n > 0)).toBe(true);
    }
  });

  it('keeps the main track the widest class at every zoom', () => {
    const main = stopsOf(trackWidthExpression(TRACK_WIDTHS.main));
    const alternate = stopsOf(trackWidthExpression(TRACK_WIDTHS.alternate));
    const sideTrip = stopsOf(trackWidthExpression(TRACK_WIDTHS.sideTrip));
    expect(main).toHaveLength(3);
    main.forEach(([zoom, width], i) => {
      expect(alternate[i][0]).toBe(zoom);
      expect(width).toBeGreaterThan(alternate[i][1]);
      expect(width).toBeGreaterThan(sideTrip[i][1]);
    });
  });

  it('draws the casing wider than the main track it outlines', () => {
    const casing = stopsOf(trackWidthExpression(TRACK_WIDTHS.mainCasing));
    const main = stopsOf(trackWidthExpression(TRACK_WIDTHS.main));
    casing.forEach(([, width], i) => expect(width).toBeGreaterThan(main[i][1]));
  });

  it('thins lines at overview zoom and fattens them for walking zoom', () => {
    const expr = trackWidthExpression(10);
    expect(expr.slice(0, 3)).toEqual(['interpolate', ['linear'], ['zoom']]);
    const [overview, hiking, walking] = stopsOf(expr);
    expect(overview[1]).toBeLessThan(hiking[1]);
    expect(hiking[1]).toBe(10);
    expect(walking[1]).toBeGreaterThan(hiking[1]);
  });
});

describe('fallbackMapStyle', () => {
  it.each(THEMES)('is a valid, self-contained MapLibre style document (%s)', (theme) => {
    const style = fallbackMapStyle(theme);
    expect(style.version).toBe(8);
    expect(style.sources).toEqual({});
    expect(style.layers).toHaveLength(1);
    expect(style.layers[0].type).toBe('background');
  });

  it('backs the dark map with a dark ground, not the light one', () => {
    const paint = (theme: MapTheme) => fallbackMapStyle(theme).layers[0].paint['background-color'];
    expect(paint('dark')).not.toBe(paint('light'));
    expect(luminance(paint('dark'))).toBeLessThan(luminance(paint('light')));
  });
});

describe('mapInk', () => {
  it('keeps the waypoint badge a white disc in both themes', () => {
    // The glyph PNGs are dark ink on transparency: the disc behind them has to
    // stay light or the glyph disappears. The category colour is the ring.
    expect(mapInk('light').badge).toBe(mapInk('dark').badge);
    expect(luminance(mapInk('dark').badge)).toBeGreaterThan(0.9);
  });

  it('inverts label ink so names read against either basemap', () => {
    expect(luminance(mapInk('light').labelText)).toBeLessThan(0.1);
    expect(luminance(mapInk('dark').labelText)).toBeGreaterThan(0.8);
  });
});

describe('the online views (LiDAR relief, vegetation)', () => {
  it('are offered by country', () => {
    expect(offeredBasemaps({ newZealand: false, australia: false })).toEqual(['default', 'relief']);
    expect(offeredBasemaps({ newZealand: false, australia: true })).toContain('vegetation');
    expect(offeredBasemaps({ newZealand: true, australia: false, bush: true })).toEqual([
      'default',
      'relief',
      'bush',
      'nz-topo50',
    ]);
    expect(offeredBasemaps({ newZealand: true, australia: false })).toEqual([
      'default',
      'relief',
      'nz-topo50',
    ]);
  });

  it('mount online even with a pack on the phone, and give way to the default without a signal', () => {
    for (const view of ['relief', 'vegetation', 'bush'] as const) {
      expect(planBaseMap({ state: 'complete' }, view, [])).toEqual({
        source: 'online',
        vectorPack: false,
        topo50PackIds: [],
      });
      expect(effectiveBasemap(view, 'online', true)).toBe(view);
      expect(effectiveBasemap(view, 'online', null)).toBe(view);
      expect(effectiveBasemap(view, 'offline', false)).toBe('default');
    }
  });
});

describe('effectiveBasemap', () => {
  it('keeps Topo50 online, and wherever there is no pack to fall back to', () => {
    expect(effectiveBasemap('nz-topo50', 'offline', true)).toBe('nz-topo50');
    expect(effectiveBasemap('nz-topo50', 'online', false)).toBe('nz-topo50');
    expect(effectiveBasemap('nz-topo50', 'online', true)).toBe('nz-topo50');
  });

  it('counts an unknown network as online', () => {
    expect(effectiveBasemap('nz-topo50', 'offline', null)).toBe('nz-topo50');
  });

  it('shows the pack instead of a blur of cached Topo50 tiles with no network', () => {
    expect(effectiveBasemap('nz-topo50', 'offline', false)).toBe('default');
  });

  it('keeps Topo50 with no network when a section pack is downloaded', () => {
    expect(effectiveBasemap('nz-topo50', 'offline', false, true)).toBe('nz-topo50');
  });

  it('never changes the default map', () => {
    expect(effectiveBasemap('default', 'offline', false)).toBe('default');
    expect(effectiveBasemap('default', 'online', true)).toBe('default');
  });
});

describe('planBaseMap (NZ Topo50 section packs)', () => {
  const north = { packId: 'te_araroa.topo50-north' };
  const south = { packId: 'te_araroa.topo50-south' };
  const complete = { state: 'complete' as const };

  it('is the vector pack decision alone on the default map', () => {
    expect(planBaseMap(complete, 'default', [{ ...north, ...complete }])).toEqual({
      source: 'offline',
      vectorPack: true,
      topo50PackIds: [],
    });
    expect(planBaseMap(undefined, 'default', [{ ...north, ...complete }]).source).toBe('online');
  });

  it('with Topo50 picked, uses every complete section, online or not', () => {
    expect(
      planBaseMap(complete, 'nz-topo50', [
        { ...north, ...complete },
        { ...south, state: 'partial' },
      ]),
    ).toEqual({ source: 'offline', vectorPack: true, topo50PackIds: [north.packId] });
  });

  it('mounts offline on a section pack alone', () => {
    expect(planBaseMap({ state: 'absent' }, 'nz-topo50', [{ ...south, ...complete }])).toEqual({
      source: 'offline',
      vectorPack: false,
      topo50PackIds: [south.packId],
    });
  });

  it('leaves a section out while it is being downloaded, as it does the vector pack', () => {
    const plan = planBaseMap({ state: 'complete', downloading: true }, 'nz-topo50', [
      { ...north, state: 'complete', downloading: true },
    ]);
    expect(plan).toEqual({ source: 'online', vectorPack: false, topo50PackIds: [] });
  });
});

describe('redownloadTargets', () => {
  const north = 'te_araroa.topo50-north';

  it('re-downloads the damaged section, not the vector pack the hiker never downloaded', () => {
    expect(
      redownloadTargets('offline-unavailable', { vectorPack: false, topo50PackIds: [north] }),
    ).toEqual({ vector: false, topo50PackIds: [north] });
  });

  it('re-downloads both when the map tried both and neither mounted', () => {
    expect(
      redownloadTargets('offline-unavailable', { vectorPack: true, topo50PackIds: [north] }),
    ).toEqual({ vector: true, topo50PackIds: [north] });
  });

  it('is the vector pack alone with no section in the plan, or for missing contours', () => {
    expect(
      redownloadTargets('offline-unavailable', { vectorPack: true, topo50PackIds: [] }),
    ).toEqual({ vector: true, topo50PackIds: [] });
    expect(
      redownloadTargets('contours-missing', { vectorPack: true, topo50PackIds: [north] }),
    ).toEqual({ vector: true, topo50PackIds: [] });
  });
});

describe('topo50NotDownloadedHere', () => {
  const sections = nzTopo50Packs('te_araroa');
  const base = {
    basemap: 'nz-topo50' as const,
    online: false,
    sections,
    readyPackIds: ['te_araroa.topo50-north'],
  };
  const wellington = { lat: -41.29, lon: 174.78 };
  const shipCove = { lat: -41.1, lon: 174.24 };

  it('is quiet on the island whose section is downloaded', () => {
    expect(topo50NotDownloadedHere({ ...base, position: wellington })).toBe(false);
  });

  it('speaks up on an island whose section is not', () => {
    expect(topo50NotDownloadedHere({ ...base, position: shipCove })).toBe(true);
  });

  it('goes by the island the map is showing before the one the hiker is on', () => {
    expect(topo50NotDownloadedHere({ ...base, position: wellington, view: shipCove })).toBe(true);
    expect(topo50NotDownloadedHere({ ...base, position: shipCove, view: wellington })).toBe(false);
    expect(topo50NotDownloadedHere({ ...base, view: shipCove })).toBe(true);
  });

  it('without a fix, speaks up only when no section is downloaded', () => {
    expect(topo50NotDownloadedHere({ ...base, position: null })).toBe(false);
    expect(topo50NotDownloadedHere({ ...base, readyPackIds: [], position: null })).toBe(true);
  });

  it('is quiet online, on the default map, on a trail without sections, and outside NZ', () => {
    expect(topo50NotDownloadedHere({ ...base, online: true, position: shipCove })).toBe(false);
    expect(topo50NotDownloadedHere({ ...base, basemap: 'default', position: shipCove })).toBe(
      false,
    );
    expect(topo50NotDownloadedHere({ ...base, sections: [], position: shipCove })).toBe(false);
    expect(topo50NotDownloadedHere({ ...base, position: { lat: -33.9, lon: 151.2 } })).toBe(false);
  });
});

describe('mapRemountKey with Topo50 layers', () => {
  it('differs by the Topo50 layers in the style, and is unchanged without any', () => {
    expect(mapRemountKey('offline', 'light', 'nz-topo50')).toBe(
      'guide-map-offline-light-nz-topo50',
    );
    expect(mapRemountKey('offline', 'light', 'nz-topo50', 'pack:north')).not.toBe(
      mapRemountKey('offline', 'light', 'nz-topo50', 'pack:north+pack:south'),
    );
  });
});
