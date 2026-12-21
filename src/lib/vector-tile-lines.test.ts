import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { decodeTileLines } from './vector-tile-lines';

/** A real tile from the app's basemap: the Routeburn Track, © OpenStreetMap contributors (ODbL). */
const ROUTEBURN = new Uint8Array(readFileSync(resolve(__dirname, '../../tests/fixtures/basemap-routeburn-z15.pbf')));

describe('decodeTileLines', () => {
  it('reads a real basemap tile’s paths with their attributes', () => {
    const { extent, lines } = decodeTileLines(ROUTEBURN, 'roads');
    expect(extent).toBe(4096);
    expect(lines).toHaveLength(3);
    expect(lines[0].properties).toMatchObject({ kind: 'path', kind_detail: 'path', name: 'Routeburn Track' });
    for (const { coords } of lines) {
      expect(coords.length % 2).toBe(0);
      expect(coords.length).toBeGreaterThanOrEqual(4);
      // Tiles overlap their neighbours by a little, never by a whole tile.
      expect(Math.min(...coords)).toBeGreaterThan(-1000);
      expect(Math.max(...coords)).toBeLessThan(5096);
    }
  });

  it('has no lines for an absent layer or an empty tile', () => {
    expect(decodeTileLines(ROUTEBURN, 'no-such-layer').lines).toEqual([]);
    expect(decodeTileLines(new Uint8Array(), 'roads').lines).toEqual([]);
  });

  it('refuses a truncated tile rather than reading past its end', () => {
    expect(() => decodeTileLines(ROUTEBURN.slice(0, 200), 'roads')).toThrow(/Truncated/);
  });
});
