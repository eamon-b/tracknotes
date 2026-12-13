import { describe, it, expect } from 'vitest';
import { CANOPY_CLASSES } from '../src/lib/basemap-style';
import {
  BUFFER_KM,
  PACK_BUFFER_KM,
  CANOPY_BANDS,
  CANOPY_MAX_ZOOM,
  CANOPY_MIN_ZOOM,
  addCellsNearPoint,
  approxKm,
  bandTippecanoeArgs,
  blockName,
  blockStamp,
  cellBounds,
  cellKey,
  cellsForLines,
  cellsGeoJson,
  coverageAsciiGrid,
  densify,
  filterCellsToBBox,
  groupCellsByBlock,
  hansenTileForBlock,
  hansenUrl,
  parseCanopyArgs,
  parseCellKey,
  reclassifyMapping,
  trailLines,
} from './build-canopy';

describe('trailLines', () => {
  const p = (lat: number, lon: number) => ({ lat, lon });

  it('cuts the main track at its route breaks, so no corridor crosses the water', () => {
    const points = [p(0, 0), p(0, 1), p(0, 2), p(0, 3), p(0, 4)];
    const lines = trailLines({ track: { points, breaks: [{ index: 2 }, { index: 4 }] } });
    expect(lines).toEqual([[p(0, 0), p(0, 1)], [p(0, 2), p(0, 3)], [p(0, 4)]]);
  });

  it('adds alternates and side trips, and ignores breaks outside the track', () => {
    const lines = trailLines({
      track: { points: [p(0, 0), p(0, 1)], breaks: [{ index: 0 }, { index: 9 }] },
      alternates: [{ points: [p(1, 1)] }, { points: [] }],
      sideTrips: [{ points: [p(2, 2)] }],
    });
    expect(lines).toEqual([[p(0, 0), p(0, 1)], [p(1, 1)], [p(2, 2)]]);
  });

  it('copes with a trail with no track', () => {
    expect(trailLines({})).toEqual([]);
  });
});

describe('densify', () => {
  it('puts no step longer than the limit', () => {
    const line = densify(
      [
        { lat: -41, lon: 145 },
        { lat: -41, lon: 146 },
      ],
      1
    );
    // ~84 km at 41°S.
    expect(line.length).toBeGreaterThan(84);
    for (let i = 1; i < line.length; i++) expect(approxKm(line[i - 1], line[i])).toBeLessThanOrEqual(1.0001);
    expect(line[0]).toEqual({ lat: -41, lon: 145 });
    expect(line[line.length - 1]).toEqual({ lat: -41, lon: 146 });
  });

  it('leaves short lines alone', () => {
    expect(densify([{ lat: 0, lon: 0 }], 1)).toEqual([{ lat: 0, lon: 0 }]);
  });
});

describe('coverage cells', () => {
  it('covers every cell within the buffer of a point and none beyond it', () => {
    const cells = new Set<string>();
    // The middle of cell (0,0) at the equator: 0.25° ≈ 27.8 km.
    addCellsNearPoint(cells, { lat: 0.125, lon: 0.125 }, 20);
    // 20 km reaches ~0.18° from the point: the 8 neighbours, nothing further.
    expect([...cells].sort()).toEqual(['-1,-1', '-1,0', '-1,1', '0,-1', '0,0', '0,1', '1,-1', '1,0', '1,1'].sort());
  });

  it('measures to the nearest edge of a cell, not its centre', () => {
    const cells = new Set<string>();
    // 1 km west of the edge between cells 0 and 1.
    addCellsNearPoint(cells, { lat: 0.125, lon: 0.25 - 1 / 111.32 }, 2);
    expect(cells.has('1,0')).toBe(true);
    expect(cells.has('0,0')).toBe(true);
    expect(cells.has('-1,0')).toBe(false);
  });

  it('widens in longitude away from the equator', () => {
    const near = (lat: number) => {
      const cells = new Set<string>();
      addCellsNearPoint(cells, { lat, lon: 0.125 }, 40);
      return new Set([...cells].map(k => parseCellKey(k).ix)).size;
    };
    expect(near(60.125)).toBeGreaterThan(near(0.125));
  });

  it('gives a corridor, not a bounding box, for a diagonal line', () => {
    const cells = cellsForLines(
      [
        [
          { lat: -45, lon: 168 },
          { lat: -41, lon: 172 },
        ],
      ],
      PACK_BUFFER_KM
    );
    const bboxCells = 16 * 16;
    expect(cells.size).toBeLessThan(bboxCells / 2);
    // The far corners of the box are not covered.
    expect(cells.has(cellKey({ ix: 168 * 4, iy: -42 * 4 }))).toBe(false);
    expect(cells.has(cellKey({ ix: 171 * 4, iy: -45 * 4 }))).toBe(false);
    // Both ends are.
    expect(cells.has(cellKey({ ix: 168 * 4, iy: -45 * 4 }))).toBe(true);
    expect(cells.has(cellKey({ ix: 172 * 4, iy: -41 * 4 }))).toBe(true);
  });

  it('filters to a box by overlap', () => {
    const cells = ['0,0', '1,0', '4,4'];
    expect([...filterCellsToBBox(cells, { west: 0.1, south: 0.1, east: 0.25, north: 0.2 })]).toEqual(['0,0']);
    expect([...filterCellsToBBox(cells, { west: 0, south: 0, east: 0.5, north: 0.25 })].sort()).toEqual(['0,0', '1,0']);
  });

  it('round-trips cell keys and bounds', () => {
    expect(parseCellKey(cellKey({ ix: -581, iy: -167 }))).toEqual({ ix: -581, iy: -167 });
    expect(cellBounds({ ix: 582, iy: -167 })).toEqual({ west: 145.5, south: -41.75, east: 145.75, north: -41.5 });
  });
});

describe('blocks and Hansen tiles', () => {
  it('names blocks by their SW corner', () => {
    expect(blockName({ lon: 145, lat: -42 })).toBe('S42E145');
    expect(blockName({ lon: -107, lat: 37 })).toBe('N37W107');
    expect(blockName({ lon: 0, lat: 0 })).toBe('N00E000');
  });

  it('groups cells into their 1° blocks', () => {
    // 145.5°E 41.75°S and 145.75°E 41.25°S are in S42E145; 146°E is in S42E146.
    const groups = groupCellsByBlock(['582,-167', '583,-165', '584,-167']);
    expect([...groups.keys()].sort()).toEqual(['S42E145', 'S42E146']);
    expect(groups.get('S42E145')).toEqual({ block: { lon: 145, lat: -42 }, cells: ['582,-167', '583,-165'] });
  });

  it('finds the Hansen tile by its top-left corner', () => {
    expect(hansenTileForBlock({ lon: 145, lat: -42 })).toBe('40S_140E');
    // A block touching the tile's top edge.
    expect(hansenTileForBlock({ lon: 175, lat: -41 })).toBe('40S_170E');
    expect(hansenTileForBlock({ lon: 175, lat: -40 })).toBe('30S_170E');
    expect(hansenTileForBlock({ lon: -107, lat: 37 })).toBe('40N_110W');
    expect(hansenTileForBlock({ lon: -110, lat: 40 })).toBe('50N_110W');
    expect(hansenTileForBlock({ lon: 0, lat: -1 })).toBe('00N_000E');
    expect(hansenTileForBlock({ lon: -1, lat: 0 })).toBe('10N_010W');
    expect(hansenUrl('40S_140E')).toMatch(/Hansen_GFC-2023-v1\.11_treecover2000_40S_140E\.tif$/);
  });
});

describe('classification', () => {
  it('maps each canopy class from basemap-style, and the rest to 0', () => {
    expect(reclassifyMapping()).toBe('[15,30)=1; [30,45)=2; [45,60)=3; [60,75)=4; [75,101)=5; DEFAULT=0');
    expect(CANOPY_CLASSES[0].min).toBe(15);
  });

  it('refuses overlapping or empty classes', () => {
    expect(() =>
      reclassifyMapping([
        { c: 1, min: 10, max: 30 },
        { c: 2, min: 20, max: 40 },
      ])
    ).toThrow(/overlap/);
    expect(() => reclassifyMapping([{ c: 1, min: 30, max: 30 }])).toThrow(/empty/);
    expect(() => reclassifyMapping([{ c: 0, min: 1, max: 30 }])).toThrow();
  });

  it('stamps a block with what it was built from', () => {
    const a = blockStamp(['1,1', '1,2']);
    expect(blockStamp(['1,1', '1,2'])).toBe(a);
    expect(blockStamp(['1,1'])).not.toBe(a);
    expect(blockStamp(['1,1', '1,2'], [{ ...CANOPY_BANDS[0], sievePixels: 99 }])).not.toBe(a);
    expect(blockStamp(['1,1', '1,2'], CANOPY_BANDS, '[0,101)=1; DEFAULT=0')).not.toBe(a);
  });
});

describe('coverage geometry', () => {
  it('writes the cells as an ASCII grid, north row first', () => {
    const grid = coverageAsciiGrid(['0,0', '1,1']);
    expect(grid.split('\n')).toEqual([
      'ncols 2',
      'nrows 2',
      'xllcorner 0',
      'yllcorner 0',
      'cellsize 0.25',
      'NODATA_value 0',
      '0 1',
      '1 0',
      '',
    ]);
  });

  it('places a southern-hemisphere grid by its lower-left cell', () => {
    const lines = coverageAsciiGrid(['582,-168', '583,-168']).split('\n');
    expect(lines.slice(0, 4)).toEqual(['ncols 2', 'nrows 1', 'xllcorner 145.5', 'yllcorner -42']);
    expect(lines[6]).toBe('1 1');
  });

  it('refuses an empty coverage', () => {
    expect(() => coverageAsciiGrid([])).toThrow();
  });

  it('writes cell squares as a cutline', () => {
    const fc = JSON.parse(cellsGeoJson(['582,-168']));
    expect(fc.features[0].geometry.coordinates[0]).toEqual([
      [145.5, -42],
      [145.75, -42],
      [145.75, -41.75],
      [145.5, -41.75],
      [145.5, -42],
    ]);
  });
});

describe('tiling', () => {
  it('covers z8–12 (the canopy zooms of the style) with the bands, without gaps or overlaps', () => {
    expect(CANOPY_BANDS[0].minZoom).toBe(CANOPY_MIN_ZOOM);
    expect(CANOPY_BANDS[CANOPY_BANDS.length - 1].maxZoom).toBe(CANOPY_MAX_ZOOM);
    for (let i = 1; i < CANOPY_BANDS.length; i++) {
      expect(CANOPY_BANDS[i].minZoom).toBe(CANOPY_BANDS[i - 1].maxZoom + 1);
      expect(CANOPY_BANDS[i].resDeg).toBeLessThan(CANOPY_BANDS[i - 1].resDeg);
    }
  });

  it('classes the top band on a finer grid than it averages onto, so z12+ edges are not pixel steps', () => {
    const top = CANOPY_BANDS[CANOPY_BANDS.length - 1];
    expect(top.smoothDeg).toBeLessThan(top.resDeg);
    for (const band of CANOPY_BANDS) expect(band.smoothDeg).toBeLessThanOrEqual(band.resDeg);
  });

  it('keeps only `c` and names both layers', () => {
    const args = bandTippecanoeArgs(CANOPY_BANDS[0], 'lo.geojsons', 'coverage.geojson', 'lo.mbtiles');
    expect(args).toContain('canopy:lo.geojsons');
    expect(args).toContain('coverage:coverage.geojson');
    expect(args[args.indexOf('-y') + 1]).toBe('c');
    expect(args[args.indexOf('-Z') + 1]).toBe('8');
    expect(args[args.indexOf('-z') + 1]).toBe('9');
    // The default 500 KB tile limit stays on.
    expect(args).not.toContain('--no-tile-size-limit');
  });
});

describe('parseCanopyArgs', () => {
  it('reads trails, a box and the pack mode', () => {
    const args = parseCanopyArgs([
      '--trails',
      'overland, te_araroa',
      '--bbox',
      '174.8,-41.3,175.9,-40.3',
      '--jobs',
      '4',
    ]);
    expect(args.trails).toEqual(['overland', 'te_araroa']);
    expect(args.bbox).toEqual({ west: 174.8, south: -41.3, east: 175.9, north: -40.3 });
    expect(args.jobs).toBe(4);
    expect(args.out).toMatch(/data\/canopy\/canopy\.pmtiles$/);
    expect(parseCanopyArgs(['--pack', 'overland']).out).toMatch(/data\/canopy\/packs\/overland\/canopy\.mbtiles$/);
  });

  it('takes the coverage buffer, 100 km by default', () => {
    expect(parseCanopyArgs([]).bufferKm).toBe(BUFFER_KM);
    expect(BUFFER_KM).toBe(100);
    expect(parseCanopyArgs(['--buffer-km', '60']).bufferKm).toBe(60);
    // Packs stay on their own 20 km corridor, whatever the archive covers.
    expect(PACK_BUFFER_KM).toBe(20);
  });

  it('refuses bad input', () => {
    expect(() => parseCanopyArgs(['--bbox', '1,2,3'])).toThrow();
    expect(() => parseCanopyArgs(['--bbox', '3,2,1,4'])).toThrow();
    expect(() => parseCanopyArgs(['--jobs', '0'])).toThrow();
    expect(() => parseCanopyArgs(['--buffer-km', '-5'])).toThrow();
    expect(() => parseCanopyArgs(['--trails'])).toThrow();
    expect(() => parseCanopyArgs(['--nope'])).toThrow();
  });
});
