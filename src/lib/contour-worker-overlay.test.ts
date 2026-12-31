/** The contour worker's overlay rules (contours/worker/src/overlay.ts), imported for real rather than copied. */

import { describe, expect, it } from 'vitest';
import { overlayFor, readOverlay, type TilePath } from '../../contours/worker/src/overlay';
import { OVERLAYS, resolveSourceConfig, SOURCES } from '../../contours/worker/src/sources';

const NZ = OVERLAYS[0];
/** A z12 tile inside the overlay's range (Travers Saddle, Nelson Lakes). */
const Z12: TilePath = { source: 'world', z: 12, x: 4013, y: 2574 };
const at = (z: number, over: Partial<TilePath> = {}): TilePath => ({
  source: 'world',
  z,
  x: Z12.x * 2 ** (z - 12),
  y: Z12.y * 2 ** (z - 12),
  ...over,
});
const bytes = (n: number): ArrayBuffer => new Uint8Array(n).fill(1).buffer;
/** An overlay archive holding the tiles named `z/x/y`. */
const archive = (...held: string[]) => {
  const reads: string[] = [];
  const read = async (z: number, x: number, y: number) => {
    reads.push(`${z}/${x}/${y}`);
    return held.includes(`${z}/${x}/${y}`) ? bytes(3) : null;
  };
  return { read, reads };
};

describe('overlayFor', () => {
  it('covers both names of the world archive from z12', () => {
    expect(overlayFor(OVERLAYS, at(12))).toBe(NZ);
    expect(overlayFor(OVERLAYS, at(15, { source: 'contours' }))).toBe(NZ);
    expect(NZ.sources.every(name => name in SOURCES)).toBe(true);
  });

  it('leaves lower zooms, other places and other sources alone', () => {
    expect(overlayFor(OVERLAYS, { source: 'world', z: 11, x: 2006, y: 1287 })).toBeNull();
    // Mt Sonder, Northern Territory
    expect(overlayFor(OVERLAYS, { source: 'world', z: 15, x: 28450, y: 18593 })).toBeNull();
    expect(overlayFor(OVERLAYS, at(12, { source: 'base' }))).toBeNull();
  });

  it('takes the range inclusively at every zoom', () => {
    const { minX, maxX, minY, maxY } = NZ.range;
    expect(overlayFor(OVERLAYS, { source: 'world', z: 14, x: minX * 4, y: minY * 4 })).toBe(NZ);
    expect(overlayFor(OVERLAYS, { source: 'world', z: 14, x: maxX * 4 + 3, y: maxY * 4 + 3 })).toBe(NZ);
    expect(overlayFor(OVERLAYS, { source: 'world', z: 14, x: maxX * 4 + 4, y: maxY * 4 })).toBeNull();
    expect(overlayFor(OVERLAYS, { source: 'world', z: 14, x: minX * 4 - 1, y: minY * 4 })).toBeNull();
  });

  it("belongs to the dataset's deployment only", () => {
    expect(resolveSourceConfig({}).overlays).toBe(OVERLAYS);
    expect(resolveSourceConfig({ SOURCES: { base: 'b.pmtiles' }, DEFAULT_SOURCE: 'base' }).overlays).toEqual([]);
  });
});

describe('readOverlay', () => {
  const cover = `12/${Z12.x}/${Z12.y}`;

  it('answers with the overlay tile, without looking further', async () => {
    const t = at(14);
    const a = archive(cover, `14/${t.x}/${t.y}`);
    expect((await readOverlay(NZ, t, a.read)) as ArrayBuffer).toHaveProperty('byteLength', 3);
    expect(a.reads).toHaveLength(1);
  });

  it('calls a missing tile under a covered one empty, so old lines never show through', async () => {
    expect(await readOverlay(NZ, at(15), archive(cover).read)).toBe('empty');
  });

  it('leaves ground the overlay does not cover to the source', async () => {
    expect(await readOverlay(NZ, at(15), archive().read)).toBeNull();
    const a = archive();
    expect(await readOverlay(NZ, at(12), a.read)).toBeNull();
    expect(a.reads).toEqual([cover]);
  });
});
