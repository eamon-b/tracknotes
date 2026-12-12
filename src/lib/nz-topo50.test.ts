import { describe, expect, it } from 'vitest';
import {
  isNewZealandTrail,
  isNzTopo50PackId,
  nzIsland,
  NZ_TOPO_50_SUBDOMAINS,
  nzTopo50PackId,
  nzTopo50Packs,
  nzTopo50TileUrl,
} from './nz-topo50';

const trail = (country: string | undefined, points: { lat: number; lon: number }[] = []) => ({
  config: { country },
  track: { points },
});

describe('isNewZealandTrail', () => {
  it('trusts a curated trail’s country', () => {
    expect(isNewZealandTrail(trail('NZ'))).toBe(true);
    // An AU trail is not NZ even if a stray point were inside the extent.
    expect(isNewZealandTrail(trail('AU', [{ lat: -41.3, lon: 174.8 }]))).toBe(false);
  });

  it('places an import by its points', () => {
    expect(isNewZealandTrail(trail(undefined, [{ lat: -45.0, lon: 168.7 }]))).toBe(true); // Queenstown
    expect(isNewZealandTrail(trail(undefined, [{ lat: -33.9, lon: 151.2 }]))).toBe(false); // Sydney
    expect(isNewZealandTrail(trail(undefined, []))).toBe(false);
  });

  it('prefers displayPoints when present', () => {
    const t = {
      config: {},
      track: { points: [{ lat: -45, lon: 168.7 }], displayPoints: [{ lat: -33.9, lon: 151.2 }] },
    };
    expect(isNewZealandTrail(t)).toBe(false);
  });
});

describe('nzTopo50TileUrl', () => {
  it('is the LINZ Data Service Web Mercator URL for layer 50767', () => {
    expect(nzTopo50TileUrl('b')).toBe(
      'https://tiles-b.data-cdn.linz.govt.nz/services;key=5516bfb8869b45e284a6a60b68e27eb3' +
        '/tiles/v4/layer=50767/EPSG:3857/{z}/{x}/{y}.png'
    );
  });

  it('keeps a Leaflet {s} placeholder as it is', () => {
    expect(nzTopo50TileUrl('{s}')).toMatch(/^https:\/\/tiles-\{s\}\.data-cdn\.linz\.govt\.nz\//);
  });

  it('names the four subdomains the service answers on', () => {
    expect(NZ_TOPO_50_SUBDOMAINS).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('Topo50 section packs', () => {
  it('offers Te Araroa a North Island and a South Island pack', () => {
    const packs = nzTopo50Packs('te_araroa');
    expect(packs.map(p => [p.section, p.packId, p.name])).toEqual([
      ['north', 'te_araroa.topo50-north', 'North Island'],
      ['south', 'te_araroa.topo50-south', 'South Island'],
    ]);
  });

  it('offers no pack for any other trail', () => {
    expect(nzTopo50Packs('heysen')).toEqual([]);
    expect(nzTopo50Packs('toString')).toEqual([]);
  });

  it('tells a Topo50 pack id from a trail id', () => {
    expect(nzTopo50PackId('te_araroa', 'south')).toBe('te_araroa.topo50-south');
    expect(isNzTopo50PackId('te_araroa.topo50-south')).toBe(true);
    expect(isNzTopo50PackId('te_araroa')).toBe(false);
    expect(isNzTopo50PackId('u_topo50-north')).toBe(false);
  });
});

describe('nzIsland', () => {
  it.each([
    ['Cape Reinga', -34.43, 172.68, 'north'],
    ['Taranaki', -39.3, 173.8, 'north'],
    ['Kapiti Island', -40.85, 174.9, 'north'],
    ['Wellington', -41.29, 174.78, 'north'],
    ['Makara', -41.22, 174.71, 'north'],
    ['Cape Palliser', -41.6, 175.3, 'north'],
    ['Farewell Spit', -40.5, 172.8, 'south'],
    ['Ship Cove', -41.1, 174.24, 'south'],
    ['Cape Jackson', -40.99, 174.3, 'south'],
    ['Cape Campbell', -41.73, 174.27, 'south'],
    ['Kaikoura', -42.4, 173.7, 'south'],
    ['Bluff', -46.6, 168.35, 'south'],
  ] as const)('puts %s on the %s island, inside that section’s bounds', (_name, lat, lon, island) => {
    expect(nzIsland(lat, lon)).toBe(island);
    const { bounds } = nzTopo50Packs('te_araroa').find(p => p.section === island)!;
    expect(lat).toBeGreaterThanOrEqual(bounds.minLat);
    expect(lat).toBeLessThanOrEqual(bounds.maxLat);
    expect(lon).toBeGreaterThanOrEqual(bounds.minLon);
    expect(lon).toBeLessThanOrEqual(bounds.maxLon);
  });

  it('is null outside New Zealand', () => {
    expect(nzIsland(-33.9, 151.2)).toBeNull();
  });
});
