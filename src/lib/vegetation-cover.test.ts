import { describe, expect, it } from 'vitest';
import { DEA_GREEN_COVER_TILE_URL, isAustralianTrail } from './vegetation-cover';

const trail = (country: string | undefined, points: { lat: number; lon: number }[] = []) => ({
  config: { country },
  track: { points },
});

describe('isAustralianTrail', () => {
  it('trusts a curated trail’s country', () => {
    expect(isAustralianTrail(trail('AU'))).toBe(true);
    expect(isAustralianTrail(trail('NZ', [{ lat: -33.7, lon: 150.3 }]))).toBe(false);
  });

  it('places an import by its points', () => {
    expect(isAustralianTrail(trail(undefined, [{ lat: -33.7, lon: 150.3 }]))).toBe(true); // Katoomba
    expect(isAustralianTrail(trail(undefined, [{ lat: -41.7, lon: 146 }]))).toBe(true); // Cradle Mountain
    expect(isAustralianTrail(trail(undefined, [{ lat: -45, lon: 168.7 }]))).toBe(false); // Queenstown
    expect(isAustralianTrail(trail(undefined))).toBe(false);
  });
});

it('asks for no year, so the service answers with its latest', () => {
  expect(DEA_GREEN_COVER_TILE_URL).toContain('{bbox-epsg-3857}');
  expect(DEA_GREEN_COVER_TILE_URL).not.toContain('time=');
});
