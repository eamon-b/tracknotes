import { describe, expect, it } from 'vitest';
import { isNewZealandTrail, NZ_TOPO_50_SUBDOMAINS, nzTopo50TileUrl } from './nz-topo50';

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
