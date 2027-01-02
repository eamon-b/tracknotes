import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUSH_AREAS, BUSH_MAX_ZOOM, BUSH_MIN_ZOOM, bushAreaFor, bushSource } from './bush-map';

const PUBLIC = join(__dirname, '../../public/data');

describe('bush map areas', () => {
  it("finds a trail's area, and none for an unknown or missing trail", () => {
    expect(bushAreaFor('abel_tasman')?.id).toBe('abel-tasman-torrent-bay');
    expect(bushAreaFor('six_foot_track')?.id).toBe('six-foot-nellies-glen');
    expect(bushAreaFor('three_capes')?.id).toBe('three-capes');
    expect(bushAreaFor('nowhere')).toBeUndefined();
    expect(bushAreaFor(undefined)).toBeUndefined();
  });

  it.each(BUSH_AREAS.map(a => [a.id, a] as const))('%s has its tiles committed at every zoom', (id, area) => {
    for (let z = BUSH_MIN_ZOOM; z <= BUSH_MAX_ZOOM; z++)
      expect(existsSync(join(PUBLIC, 'bush', id, `${z}`))).toBe(true);
    const [w, s, e, n] = area.bounds;
    expect(w).toBeLessThan(e);
    expect(s).toBeLessThan(n);
    // A tile column at the deepest zoom lies inside the stated bounds.
    const cols = readdirSync(join(PUBLIC, 'bush', id, `${BUSH_MAX_ZOOM}`)).map(Number);
    const col = (lon: number) => Math.floor(((lon + 180) / 360) * 2 ** BUSH_MAX_ZOOM);
    expect(Math.min(...cols)).toBe(col(w));
    expect(Math.max(...cols)).toBe(col(e));
  });

  it('builds a source under the given base, credited', () => {
    const s = bushSource(BUSH_AREAS[0], 'https://example.test/data/bush/');
    expect(s.tiles).toEqual(['https://example.test/data/bush/abel-tasman-torrent-bay/{z}/{x}/{y}.pbf']);
    expect(s.attribution).toContain('CC BY 4.0');
  });
});
