// @vitest-environment node
import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { deflateSync } from 'zlib';
import { fileURLToPath } from 'url';
import type { RouteBreak } from '../../src/lib/trail-types.js';
import {
  TOPO50_ATTRIBUTION,
  TOPO50_CORRIDOR_HALF_WIDTH_M,
  TOPO50_TRAILS,
  allTopo50PackIds,
  corridorTiles,
  findSplitIndex,
  isBlankPaletteTile,
  isPaletteTile,
  lonLatToTileXY,
  parseLdsUpdatedDate,
  planTopo50Tiles,
  readPngInfo,
  routeLinesBounds,
  sectionRouteLines,
  segmentBoxDistance,
  tileKey,
  tileLonLatBounds,
  tileMercatorBounds,
  tmsRow,
  topo50Metadata,
  topo50PackId,
  topo50Resampling,
  type LatLon,
  type Topo50TrailConfig,
  type Topo50TrailInput,
} from './topo50-pack.js';
import { TOPO50_PACK_IDS } from './topo50-pack-ids.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** A straight run of points from a to b, n of them. */
function run(a: LatLon, b: LatLon, n: number): LatLon[] {
  return Array.from({ length: n }, (_, i) => ({
    lat: a.lat + ((b.lat - a.lat) * i) / (n - 1),
    lon: a.lon + ((b.lon - a.lon) * i) / (n - 1),
  }));
}

function routeBreak(index: number): RouteBreak {
  return { index, displayIndex: index, km: 0, straightLineKm: 0, fromTrack: 'a', toTrack: 'b' };
}

/**
 * Three stretches: a north run, a ferry across to a middle run, and a river
 * break to a south run. The split is named at the ferry.
 */
function fixtureTrail(): Topo50TrailInput {
  const north = run({ lat: -40.0, lon: 175.0 }, { lat: -41.0, lon: 175.0 }, 11);
  const middle = run({ lat: -41.3, lon: 174.0 }, { lat: -42.0, lon: 173.5 }, 8);
  const south = run({ lat: -42.1, lon: 173.5 }, { lat: -43.0, lon: 172.0 }, 10);
  return {
    track: { points: [...north, ...middle, ...south], breaks: [routeBreak(11), routeBreak(19)] },
    alternates: [
      { name: 'North bypass', points: run({ lat: -40.2, lon: 175.0 }, { lat: -40.4, lon: 175.05 }, 5) },
      { name: 'South bypass', points: run({ lat: -42.5, lon: 172.9 }, { lat: -42.7, lon: 172.6 }, 5) },
    ],
    sideTrips: [{ name: 'Middle side trip', points: run({ lat: -41.5, lon: 173.9 }, { lat: -41.6, lon: 173.8 }, 3) }],
  };
}

const FIXTURE_CONFIG: Topo50TrailConfig = {
  sections: [
    { id: 'north', label: 'North Island' },
    { id: 'south', label: 'South Island' },
  ],
  splits: [{ name: 'Ferry', near: { lat: -41.15, lon: 174.5 }, maxDistanceKm: 30 }],
};

describe('pack ids', () => {
  it("names a pack after its trail and section, under the trail's own prefix", () => {
    expect(topo50PackId('te_araroa', 'north')).toBe('te_araroa.topo50-north');
    expect(allTopo50PackIds()).toEqual(['te_araroa.topo50-north', 'te_araroa.topo50-south']);
  });

  it('lists the same packs as the e2e tile check, which cannot import TypeScript', () => {
    expect([...TOPO50_PACK_IDS]).toEqual(allTopo50PackIds());
  });
});

describe('findSplitIndex', () => {
  it('picks the break whose crossing passes nearest the named place', () => {
    expect(findSplitIndex(fixtureTrail().track, FIXTURE_CONFIG.splits[0])).toBe(11);
    expect(
      findSplitIndex(fixtureTrail().track, { name: 'River', near: { lat: -42.05, lon: 173.5 }, maxDistanceKm: 10 })
    ).toBe(19);
  });

  it('refuses a split with no break near enough, and a track with none', () => {
    const far = { name: 'Nowhere', near: { lat: -45, lon: 170 }, maxDistanceKm: 30 };
    expect(() => findSplitIndex(fixtureTrail().track, far)).toThrow(/Nowhere: the nearest route break is .* km away/);
    const track = { ...fixtureTrail().track, breaks: [] };
    expect(() => findSplitIndex(track, FIXTURE_CONFIG.splits[0])).toThrow(/no route breaks/);
  });
});

describe('sectionRouteLines', () => {
  it('gives each section its own stretches, cut at every break, with the variants that join them', () => {
    const trail = fixtureTrail();
    const north = sectionRouteLines(trail, FIXTURE_CONFIG, 'north');
    expect(north.map(l => [l.name, l.points.length])).toEqual([
      ['main track, stretch 1', 11],
      ['North bypass', 5],
    ]);
    const south = sectionRouteLines(trail, FIXTURE_CONFIG, 'south');
    expect(south.map(l => [l.name, l.points.length])).toEqual([
      ['main track, stretch 1', 8],
      ['main track, stretch 2', 10],
      ['South bypass', 5],
      ['Middle side trip', 3],
    ]);
    // The river break is not bridged: no line runs from the middle run's end to the south run's start.
    expect(south[0].points.at(-1)).toEqual({ lat: -42.0, lon: 173.5 });
    expect(south[1].points[0]).toEqual({ lat: -42.1, lon: 173.5 });
  });

  it('puts a variant whose ends are in two sections in both', () => {
    const trail = fixtureTrail();
    trail.alternates = [
      { name: 'Straddler', points: [trail.track.points[10], { lat: -41.15, lon: 174.5 }, trail.track.points[11]] },
    ];
    for (const section of ['north', 'south']) {
      expect(sectionRouteLines(trail, FIXTURE_CONFIG, section).map(l => l.name)).toContain('Straddler');
    }
  });

  it('refuses an unknown section and a config whose splits do not match its sections', () => {
    expect(() => sectionRouteLines(fixtureTrail(), FIXTURE_CONFIG, 'east')).toThrow(/unknown section "east"/);
    expect(() => sectionRouteLines(fixtureTrail(), { ...FIXTURE_CONFIG, splits: [] }, 'north')).toThrow(
      /2 sections need 1 splits/
    );
  });

  it('splits Te Araroa at Cook Strait, Wellington to Ship Cove', () => {
    const trail = JSON.parse(fs.readFileSync(path.join(REPO, 'mobile/assets/trails/te_araroa.json'), 'utf-8'));
    const config = TOPO50_TRAILS.te_araroa;
    const north = sectionRouteLines(trail, config, 'north');
    const south = sectionRouteLines(trail, config, 'south');
    const northMain = north.filter(l => l.name.startsWith('main track'));
    const southMain = south.filter(l => l.name.startsWith('main track'));
    // Cape Reinga to Wellington; Ship Cove to Bluff.
    expect(northMain[0].points[0].lat).toBeGreaterThan(-34.5);
    expect(northMain.at(-1)!.points.at(-1)!.lat).toBeCloseTo(-41.34, 1);
    expect(southMain[0].points[0].lat).toBeCloseTo(-41.09, 1);
    expect(southMain.at(-1)!.points.at(-1)!.lat).toBeLessThan(-46.5);
    // Every main-track point is in exactly one section.
    const count = (lines: typeof north) => lines.reduce((n, l) => n + l.points.length, 0);
    expect(count(northMain) + count(southMain)).toBe(trail.track.points.length);
    // The variants are on their own island: none of the North Island's south of Cook Strait.
    expect(routeLinesBounds(north).south).toBeGreaterThan(-41.5);
    expect(routeLinesBounds(south).north).toBeLessThan(-40.9);
    expect(north.length + south.length).toBe(northMain.length + southMain.length + trail.alternates.length);
  });
});

describe('tile geometry', () => {
  it('agrees with itself between degrees, tile numbers and Mercator metres', () => {
    // Wellington at z15, a tile whose numbers the e2e check and LDS agree on.
    const xy = lonLatToTileXY(174.7762, -41.2865, 15);
    const tile = { z: 15, x: Math.floor(xy.x), y: Math.floor(xy.y) };
    const deg = tileLonLatBounds(tile);
    expect(174.7762).toBeGreaterThanOrEqual(deg.west);
    expect(174.7762).toBeLessThan(deg.east);
    expect(-41.2865).toBeGreaterThanOrEqual(deg.south);
    expect(-41.2865).toBeLessThan(deg.north);
    const m = tileMercatorBounds(tile);
    expect(m.maxX - m.minX).toBeCloseTo(1222.99, 1);
    expect(m.maxY - m.minY).toBeCloseTo(1222.99, 1);
    expect((m.minX / 20037508.342789244) * 180).toBeCloseTo(deg.west, 9);
    expect(tmsRow(tile)).toBe(2 ** 15 - 1 - tile.y);
    expect(tmsRow({ z: 0, x: 0, y: 0 })).toBe(0);
    expect(tileKey(tile)).toBe(`15/${tile.x}/${tile.y}`);
  });

  it('measures the distance from a segment to a box', () => {
    const box = { x0: 0, y0: 0, x1: 1, y1: 1 };
    expect(segmentBoxDistance(-1, 0.5, 2, 0.5, box)).toBe(0); // crosses it
    expect(segmentBoxDistance(0.2, 0.2, 0.3, 0.3, box)).toBe(0); // inside it
    expect(segmentBoxDistance(-2, 0.5, -1, 0.5, box)).toBeCloseTo(1); // end-on
    expect(segmentBoxDistance(-1, 2, 2, 2, box)).toBeCloseTo(1); // passes above
    expect(segmentBoxDistance(2, 0, 3, -1, box)).toBeCloseTo(1); // off a corner
    expect(segmentBoxDistance(1.5, 1.5, 1.5, 1.5, box)).toBeCloseTo(Math.SQRT1_2); // a point
    expect(segmentBoxDistance(-1, 1.5, 1.5, -1, box)).toBe(0); // clips the corner
  });
});

describe('corridorTiles', () => {
  const line = { name: 'line', points: run({ lat: -41.0, lon: 175.0 }, { lat: -41.1, lon: 175.2 }, 4) };

  it('at width 0, is the tiles the line passes through', () => {
    const tiles = corridorTiles([line], 15, 0);
    for (const p of line.points) {
      const xy = lonLatToTileXY(p.lon, p.lat, 15);
      expect(tiles.map(tileKey)).toContain(`15/${Math.floor(xy.x)}/${Math.floor(xy.y)}`);
    }
    // A 19 km diagonal through ~0.94 km tiles: a staircase of a few dozen.
    expect(tiles.length).toBeGreaterThan(20);
    expect(tiles.length).toBeLessThan(60);
  });

  it('takes every tile within the width and none well beyond it', () => {
    const z = 15;
    const halfWidthM = 2000;
    const tiles = new Set(corridorTiles([line], z, halfWidthM).map(tileKey));
    // Brute force over a box around the line, measuring in ground metres.
    const metresPerDegLat = 111_195;
    const metresPerDegLon = metresPerDegLat * Math.cos((-41.05 * Math.PI) / 180);
    const toM = (p: LatLon) => ({ x: p.lon * metresPerDegLon, y: p.lat * metresPerDegLat });
    const a = toM(line.points[0]);
    const b = toM(line.points.at(-1)!);
    const nw = lonLatToTileXY(174.9, -40.9, z);
    const se = lonLatToTileXY(175.3, -41.2, z);
    let checked = 0;
    for (let x = Math.floor(nw.x); x <= Math.floor(se.x); x++) {
      for (let y = Math.floor(nw.y); y <= Math.floor(se.y); y++) {
        const deg = tileLonLatBounds({ z, x, y });
        const sw = toM({ lat: deg.south, lon: deg.west });
        const ne = toM({ lat: deg.north, lon: deg.east });
        const d = segmentBoxDistance(a.x, a.y, b.x, b.y, { x0: sw.x, y0: sw.y, x1: ne.x, y1: ne.y });
        // 1 % slack for the flat-earth brute force against the Mercator plan.
        if (d < halfWidthM * 0.99) expect(tiles.has(`${z}/${x}/${y}`)).toBe(true);
        if (d > halfWidthM * 1.01) expect(tiles.has(`${z}/${x}/${y}`)).toBe(false);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(300);
  });

  it('grows with the width, and buffers a single point', () => {
    const narrow = corridorTiles([line], 14, 2000).length;
    const wide = corridorTiles([line], 14, 5000).length;
    expect(wide).toBeGreaterThan(narrow);
    const point = corridorTiles([{ name: 'point', points: [{ lat: -41, lon: 175 }] }], 15, 1500);
    expect(point.length).toBeGreaterThanOrEqual(9);
    expect(point.length).toBeLessThanOrEqual(25);
  });

  it('never bridges a route break', () => {
    const trail = fixtureTrail();
    const lines = sectionRouteLines(trail, FIXTURE_CONFIG, 'south');
    const tiles = new Set(corridorTiles(lines, 15, 2000).map(tileKey));
    // Midway across the 0.1° river break, 5.5 km from either side.
    const mid = lonLatToTileXY(173.5, -42.05, 15);
    expect(tiles.has(`15/${Math.floor(mid.x)}/${Math.floor(mid.y)}`)).toBe(false);
  });

  it('plans 5 km to z14 and 2 km at z15', () => {
    expect(TOPO50_CORRIDOR_HALF_WIDTH_M).toEqual({
      8: 5000,
      9: 5000,
      10: 5000,
      11: 5000,
      12: 5000,
      13: 5000,
      14: 5000,
      15: 2000,
    });
    const plan = planTopo50Tiles([line]);
    expect([...plan.keys()]).toEqual([8, 9, 10, 11, 12, 13, 14, 15]);
    expect(plan.get(15)).toEqual(corridorTiles([line], 15, 2000));
    expect(plan.get(14)).toEqual(corridorTiles([line], 14, 5000));
    expect(plan.get(8)!.length).toBeGreaterThanOrEqual(1);
  });
});

describe('topo50Resampling', () => {
  it('is lanczos near the source resolution and average further out', () => {
    expect([8, 12, 13, 15].map(topo50Resampling)).toEqual(['average', 'average', 'lanczos', 'lanczos']);
  });
});

describe('parseLdsUpdatedDate', () => {
  it("reads the last data update from an LDS export's layer description", () => {
    const text = [
      ' Processing steps applied by LINZ Data Service',
      '- imported to LINZ Data Service in GeoTIFF format on 16 Feb 2012',
      '- updated with new data on 3 Jun 2025',
      '- updated with new data on 30 Sep 2026',
      '- converted by LINZ Data Service to GeoTIFF on 12 Dec 2026 (reference #4745055)',
    ].join('\n');
    expect(parseLdsUpdatedDate(text)).toBe('2026-09-30');
    expect(parseLdsUpdatedDate('no dates here')).toBeNull();
  });
});

describe('topo50Metadata', () => {
  it('credits LINZ and describes the tiles as MBTiles readers expect', () => {
    const meta = topo50Metadata({
      trailName: 'Te Araroa',
      section: { id: 'north', label: 'North Island' },
      bounds: { west: 172.61, south: -41.3712345678, east: 176.1, north: -34.37 },
      minZoom: 8,
      maxZoom: 15,
      sourceUpdated: '2026-09-30',
      built: '2026-12-13',
    });
    expect(TOPO50_ATTRIBUTION).toBe(
      'NZ Topo50 sourced from the LINZ Data Service, CC BY 4.0; reprojected and tiled by Tracknotes'
    );
    expect(meta).toMatchObject({
      name: 'Te Araroa: NZ Topo50, North Island',
      attribution: TOPO50_ATTRIBUTION,
      format: 'png',
      type: 'baselayer',
      minzoom: '8',
      maxzoom: '15',
      bounds: '172.61,-41.371235,176.1,-34.37',
      center: '174.355,-37.870617,10',
    });
    expect(meta.description).toContain('data updated 2026-09-30');
    expect(Object.values(meta).every(v => typeof v === 'string')).toBe(true);
  });
});

// --- PNG fixtures ------------------------------------------------------------

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  // The reader never checks CRCs, so a zero one does.
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

function png(opts: { colorType: number; size?: number; palette?: number; alpha?: number[] }): Buffer {
  const size = opts.size ?? 256;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = opts.colorType;
  const parts = [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr)];
  if (opts.palette) parts.push(chunk('PLTE', Buffer.alloc(opts.palette * 3, 200)));
  if (opts.alpha) parts.push(chunk('tRNS', Buffer.from(opts.alpha)));
  parts.push(chunk('IDAT', deflateSync(Buffer.alloc(size + 1))), chunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

describe('PNG checks', () => {
  it('reads the header and palette', () => {
    expect(readPngInfo(png({ colorType: 3, palette: 3, alpha: [0, 128] }))).toEqual({
      width: 256,
      height: 256,
      bitDepth: 8,
      colorType: 3,
      paletteSize: 3,
      paletteAlpha: [0, 128],
    });
  });

  it('takes a 256 px palette PNG as a tile, and nothing else', () => {
    expect(isPaletteTile(readPngInfo(png({ colorType: 3, palette: 64 })))).toBe(true);
    expect(isPaletteTile(readPngInfo(png({ colorType: 6 })))).toBe(false);
    expect(isPaletteTile(readPngInfo(png({ colorType: 3, palette: 64, size: 512 })))).toBe(false);
  });

  it('calls a tile blank only when every palette colour is transparent', () => {
    expect(isBlankPaletteTile(readPngInfo(png({ colorType: 3, palette: 1, alpha: [0] })))).toBe(true);
    expect(isBlankPaletteTile(readPngInfo(png({ colorType: 3, palette: 2, alpha: [0] })))).toBe(false);
    expect(isBlankPaletteTile(readPngInfo(png({ colorType: 3, palette: 2, alpha: [0, 1] })))).toBe(false);
    expect(isBlankPaletteTile(readPngInfo(png({ colorType: 3, palette: 4 })))).toBe(false);
    expect(isBlankPaletteTile(readPngInfo(png({ colorType: 6 })))).toBe(false);
  });

  it('refuses what is not a PNG', () => {
    expect(() => readPngInfo(Buffer.from('GIF89a and then some more bytes to pass the length'))).toThrow(/not a PNG/);
    const full = png({ colorType: 3, palette: 64 });
    expect(() => readPngInfo(full.subarray(0, 40))).toThrow(/ends before its image data/);
    expect(() => readPngInfo(full.subarray(0, 100))).toThrow(/PLTE is cut off/);
  });
});
