import { bushAreaFor } from '@lib/bush-map';
import { appCredits, mapCreditLabel, mapCredits, trailDataCredit } from '../credits';
import { bundledTrailIds, getBundledTrail } from '../../services/trail-assets';

describe('trailDataCredit', () => {
  it('reads a dataSource with its link', () => {
    expect(
      trailDataCredit({
        text: ' From the trust. ',
        url: 'https://example.org/',
        linkText: 'Trust',
      }),
    ).toEqual({
      label: 'Trail data',
      text: 'From the trust.',
      url: 'https://example.org/',
      linkText: 'Trust',
    });
  });

  it('labels a link with its URL when there is no linkText', () => {
    expect(trailDataCredit({ text: 'x', url: 'https://example.org/' })?.linkText).toBe(
      'https://example.org/',
    );
  });

  it('drops a link that is not http(s)', () => {
    const line = trailDataCredit({ text: 'x', url: 'javascript:alert(1)', linkText: 'y' });
    expect(line).toEqual({ label: 'Trail data', text: 'x' });
    expect(trailDataCredit({ text: 'x', url: 'example.org' })?.url).toBeUndefined();
  });

  it('is null without usable text', () => {
    expect(trailDataCredit(undefined)).toBeNull();
    expect(trailDataCredit('text')).toBeNull();
    expect(trailDataCredit({ text: '  ' })).toBeNull();
    expect(trailDataCredit({ url: 'https://example.org/' })).toBeNull();
  });
});

describe('mapCredits', () => {
  const labels = (basemap: 'online' | 'offline' | null, ds?: unknown) =>
    mapCredits(basemap, ds).map((l) => l.label);

  it('credits the basemap, OSM, contours, canopy, online relief and the trail', () => {
    expect(labels('online', { text: 'x' })).toEqual([
      'Base map',
      'Map data',
      'Contours',
      'Tree canopy',
      'Relief',
      'Trail data',
    ]);
    // Offline packs carry no DEM, so no relief.
    expect(labels('offline')).toEqual(['Base map', 'Map data', 'Contours', 'Tree canopy']);
    for (const basemap of ['online', 'offline'] as const) {
      const lines = mapCredits(basemap, undefined);
      expect(lines[0].text).toMatch(/Protomaps/);
      expect(lines.find((l) => l.label === 'Tree canopy')?.text).toMatch(
        /Hansen\/UMD\/Google\/USGS\/NASA.*CC BY 4\.0/,
      );
      expect(lines.some((l) => /OpenFreeMap|OpenMapTiles/.test(l.text))).toBe(false);
    }
    expect(mapCredits('online', undefined).find((l) => l.label === 'Relief')?.text).toMatch(
      /Mapterhorn/,
    );
  });

  it('has no base map line for the fallback style, and always credits OSM', () => {
    expect(labels(null)).toEqual(['Map data', 'Contours']);
    expect(mapCredits(null, undefined)[0].text).toMatch(/OpenStreetMap contributors/);
  });
});

describe('mapCredits with NZ Topo50', () => {
  const labels = (basemap: 'online' | 'offline' | null) =>
    mapCredits(basemap, { text: 'x' }, 'online').map((l) => l.label);

  it('credits the point cloud behind the bush map, and no canopy', () => {
    const area = bushAreaFor('abel_tasman');
    const labels = mapCredits('online', null, null, 'bush', area).map((l) => l.label);
    expect(labels).toContain('Bush map');
    expect(labels).not.toContain('Tree canopy');
    expect(mapCredits('online', null, null, 'default', area).map((l) => l.label)).not.toContain(
      'Bush map',
    );
  });

  it('online, credits LINZ in place of the basemap, contours, canopy and relief it hides', () => {
    expect(labels('online')).toEqual(['NZ Topo50', 'Map data', 'Trail data']);
    expect(mapCredits('online', undefined, 'online')[0].text).toMatch(
      /LINZ Data Service.*CC BY 4\.0/,
    );
    expect(mapCredits('online', undefined, 'online')[0].url).toBe(
      'https://data.linz.govt.nz/layer/50767-nz-topo50-maps/',
    );
  });

  it('over an offline pack, credits LINZ first and the pack under it', () => {
    expect(labels('offline')).toEqual([
      'NZ Topo50',
      'Base map',
      'Map data',
      'Contours',
      'Tree canopy',
      'Trail data',
    ]);
  });

  it('has no Topo50 on the bare fallback style', () => {
    expect(labels(null)).toEqual(['Map data', 'Contours', 'Trail data']);
  });

  it('names LINZ on the map itself', () => {
    expect(mapCreditLabel('online', 'online')).toMatch(/LINZ/);
    expect(mapCreditLabel('offline', 'online')).toMatch(/LINZ.*OpenStreetMap/);
    expect(mapCreditLabel(null, 'online')).toBe('© OpenStreetMap');
  });
});

describe('mapCredits with downloaded NZ Topo50 section packs', () => {
  const labels = (topo50: 'pack' | 'pack-only') =>
    mapCredits('offline', { text: 'x' }, topo50).map((l) => l.label);

  it('over the vector pack, credits the section pack first and the pack under it', () => {
    expect(labels('pack')).toEqual([
      'NZ Topo50',
      'Base map',
      'Map data',
      'Contours',
      'Tree canopy',
      'Trail data',
    ]);
  });

  it('says Tracknotes reprojected and tiled the pack', () => {
    const [line] = mapCredits('offline', undefined, 'pack');
    expect(line.text).toMatch(/LINZ Data Service.*CC BY 4\.0.*reprojected and tiled by Tracknotes/);
    expect(line.url).toBe('https://data.linz.govt.nz/layer/50767-nz-topo50-maps/');
  });

  it('alone, credits only Topo50, OpenStreetMap and the trail', () => {
    expect(labels('pack-only')).toEqual(['NZ Topo50', 'Map data', 'Trail data']);
    expect(mapCreditLabel('offline', 'pack-only')).toBe('NZ Topo50 LINZ CC BY 4.0');
    expect(mapCreditLabel('offline', 'pack')).toMatch(/LINZ.*Protomaps/);
  });
});

it('app credits list NZ Topo50', () => {
  expect(appCredits().some((l) => l.label === 'NZ Topo50')).toBe(true);
});

it('the on-map label always credits OpenStreetMap, and the base map that mounted', () => {
  expect(mapCreditLabel('online')).toBe('Protomaps © OpenStreetMap');
  expect(mapCreditLabel('offline')).toBe('Protomaps © OpenStreetMap');
  expect(mapCreditLabel(null)).toBe('© OpenStreetMap');
});

it('app credits include Open-Meteo for the climate data', () => {
  expect(appCredits().some((l) => /Open-Meteo/.test(l.text))).toBe(true);
});

it('every bundled trail credits its track data', () => {
  for (const id of bundledTrailIds()) {
    const trail = getBundledTrail(id)!;
    expect([id, trailDataCredit(trail.config.dataSource) !== null]).toEqual([id, true]);
  }
});
