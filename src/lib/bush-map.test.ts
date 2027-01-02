import { describe, expect, it } from 'vitest';
import { BUSH_AREAS, bushAreaFor, bushShowsAt, bushSource } from './bush-map';

describe('bush map areas', () => {
  it("finds a trail's area, and none for an unknown or missing trail", () => {
    expect(bushAreaFor('abel_tasman')?.id).toBe('abel-tasman-torrent-bay');
    expect(bushAreaFor('six_foot_track')?.id).toBe('six-foot-nellies-glen');
    expect(bushAreaFor('three_capes')?.id).toBe('three-capes');
    expect(bushAreaFor('nowhere')).toBeUndefined();
    expect(bushAreaFor(undefined)).toBeUndefined();
  });

  it.each(BUSH_AREAS.map(a => [a.id, a] as const))('%s names an uploaded build and a real box', (_, area) => {
    expect(area.rev).toMatch(/^[0-9a-f]{12}$/);
    const [w, s, e, n] = area.bounds;
    expect(w).toBeLessThan(e);
    expect(s).toBeLessThan(n);
  });

  it('draws nothing until a source tile covers the screen', () => {
    expect(bushShowsAt(11.9)).toBe(false);
    expect(bushShowsAt(12)).toBe(true);
  });

  it('builds a credited source', () => {
    const s = bushSource(BUSH_AREAS[0]);
    expect(s.tiles).toEqual(['https://data.tracknotes.info/bush/abel-tasman-torrent-bay/2ccc5742ad9e/{z}/{x}/{y}.pbf']);
    expect(s.attribution).toContain('CC BY 4.0');
  });
});
