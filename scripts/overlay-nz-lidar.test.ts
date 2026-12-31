import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TileManifest } from '../src/lib/types.js';
import { overlaySql, withContours } from './overlay-nz-lidar.js';

const hasSqlite = (() => {
  try {
    execFileSync('sqlite3', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const SCHEMA = `CREATE TABLE map (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_id TEXT);
CREATE UNIQUE INDEX map_index ON map (zoom_level, tile_column, tile_row);
CREATE TABLE images (zoom_level integer, tile_data blob, tile_id text);
CREATE UNIQUE INDEX images_id ON images (zoom_level, tile_id);
CREATE VIEW tiles AS SELECT map.zoom_level AS zoom_level, map.tile_column AS tile_column, map.tile_row AS tile_row, images.tile_data AS tile_data FROM map JOIN images ON images.tile_id = map.tile_id and images.zoom_level = map.zoom_level;`;

describe.skipIf(!hasSqlite && !process.env.CI)('overlaySql', () => {
  let dir: string;
  const sqlite = (file: string, input: string): string =>
    execFileSync('sqlite3', ['-bail', path.join(dir, file)], { input, encoding: 'utf8' });
  /** `[z, x, tmsRow, contents]`; tiles with the same contents share an image, as tippecanoe writes them. */
  const build = (file: string, tiles: [number, number, number, string][]): void => {
    sqlite(
      file,
      SCHEMA +
        tiles
          .map(
            ([z, x, y, data]) =>
              `INSERT INTO map VALUES (${z}, ${x}, ${y}, 'id-${data}'); INSERT OR IGNORE INTO images VALUES (${z}, '${data}', 'id-${data}');`
          )
          .join('\n')
    );
  };

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "nz-lidar's-"));
    build('pack.mbtiles', [
      [11, 5, 10, 'low'],
      [12, 10, 20, 'old'],
      [13, 20, 40, 'old'],
      [13, 21, 41, 'old-flat'],
      [12, 11, 20, 'old'],
      [13, 22, 40, 'keep'],
    ]);
    build('lidar.mbtiles', [
      [12, 10, 20, 'new'],
      [13, 20, 40, 'new'],
      [12, 99, 99, 'elsewhere'],
      [13, 198, 198, 'elsewhere'],
    ]);
  });
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('replaces covered tiles, empties the ones LiDAR lacks, and leaves the rest', () => {
    const run = () => sqlite('pack.mbtiles', overlaySql(path.join(dir, 'lidar.mbtiles')));
    const read = () =>
      sqlite('pack.mbtiles', 'SELECT zoom_level, tile_column, tile_row, tile_data FROM tiles ORDER BY 1, 2, 3;')
        .trim()
        .split('\n');
    const expected = ['11|5|10|low', '12|10|20|new', '12|11|20|old', '13|20|40|new', '13|22|40|keep'];
    expect(run()).toContain('covered=1');
    expect(read()).toEqual(expected);
    // No image is left behind for the phone to download, nor the working index.
    expect(sqlite('pack.mbtiles', 'SELECT count(*) FROM images;').trim()).toBe('5');
    expect(sqlite('pack.mbtiles', "SELECT count(*) FROM sqlite_master WHERE name = 'map_tile_id';").trim()).toBe('0');
    run();
    expect(read()).toEqual(expected);
  });
});

describe('withContours', () => {
  const manifest: TileManifest = {
    trailId: 'kepler',
    version: '2026-12-14',
    files: [
      { name: 'base.mbtiles', size: 10, sha256: 'b', key: 'base.b.mbtiles' },
      { name: 'contours.mbtiles', size: 20, sha256: 'c', key: 'contours.c.mbtiles' },
    ],
    totalSize: 30,
    bounds: [1, 2, 3, 4],
    zoomRange: [4, 15],
  };

  it('changes only the contours entry, the version and the total', () => {
    const sha256 = 'a1b2c3d4e5f60718';
    const out = withContours(manifest, { size: 25, sha256, md5: 'm' }, '2026-12-31');
    expect(out.files[0]).toEqual(manifest.files[0]);
    expect(out.files[1]).toEqual({
      name: 'contours.mbtiles',
      size: 25,
      sha256,
      md5: 'm',
      key: 'contours.a1b2c3d4e5f6.mbtiles',
    });
    expect(out).toMatchObject({ version: '2026-12-31', totalSize: 35, bounds: [1, 2, 3, 4], zoomRange: [4, 15] });
  });

  it('refuses a pack without contours', () => {
    expect(() =>
      withContours({ ...manifest, files: [manifest.files[0]] }, { size: 1, sha256: 'x', md5: 'y' }, 'v')
    ).toThrow(/no contours\.mbtiles/);
  });
});
