// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gzipSync } from 'zlib';
import { execFileSync } from 'child_process';
import { randomBytes } from 'crypto';
import {
  MAX_RETRY_AFTER_MS,
  fetchWithRetries,
  httpRangeReader,
  readPrefix,
  readMetadata,
  readZoomTiles,
  tableColumns,
  indexColumns,
} from './http-mbtiles.mjs';
import { checkZ9Tiered, contourElevations } from './mvt-contours.mjs';

// --- A minimal vector tile encoder, enough to build contour tiles ---

function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 0x80) {
    out.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  out.push(n);
  return out;
}

function field(num: number, bytes: number[]): number[] {
  return [...varint(num * 8 + 2), ...varint(bytes.length), ...bytes];
}

function vfield(num: number, value: number): number[] {
  return [...varint(num * 8), ...varint(value)];
}

const utf8 = (s: string) => [...Buffer.from(s, 'utf8')];

/** A tile with one `contour` layer holding a line per elevation. */
function contourTile(elevations: number[], layerName = 'contour', valueField = 4): Uint8Array {
  const distinct = [...new Set(elevations)];
  const layer = [
    ...vfield(15, 2),
    ...field(1, utf8(layerName)),
    ...elevations.flatMap(e =>
      field(2, [
        ...field(2, [...varint(0), ...varint(distinct.indexOf(e))]),
        ...vfield(3, 2),
        ...field(4, [...varint(9), 0, 0, ...varint(10), 2, 2]),
      ])
    ),
    ...field(3, utf8('elevation')),
    // sint values for negative elevations, int for the rest: both decode.
    ...distinct.flatMap(e => field(4, e < 0 ? vfield(6, -2 * e - 1) : vfield(valueField, e))),
    ...vfield(5, 4096),
  ];
  return Uint8Array.from(field(3, layer));
}

// --- Fixtures: mbtiles in both layouts, written with node:sqlite ---

let dir: string;

function readerFor(file: string) {
  const bytes = fs.readFileSync(file);
  const reads: Array<[number, number]> = [];
  const read = async (start: number, end: number) => {
    reads.push([start, end]);
    return new Uint8Array(bytes.subarray(start, end + 1));
  };
  return { read, reads, size: bytes.length };
}

interface Tile {
  z: number;
  x: number;
  y: number;
  data: Uint8Array;
}

/** Tiles at z9–z12, big enough (≈6 KB, incompressible) to overflow a page. */
function fixtureTiles(): Tile[] {
  const tiles: Tile[] = [];
  const noise = (n: number) => new Uint8Array(randomBytes(n));
  for (let z = 9; z <= 12; z++) {
    const span = 2 ** (z - 7);
    for (let x = 0; x < span; x++) {
      for (let y = 0; y < span; y++) {
        const elevations = z === 9 ? [100 * (x + 1), 200 * (y + 1)] : [10 * (x + 1), 20 * (y + 1)];
        const tile = contourTile(elevations);
        // Noise after the tile is a second, unknown layer-free field run: keep
        // the tile decodable by wrapping it as an ignored field 99.
        const padded = Uint8Array.from([...tile, ...field(99, [...noise(z === 9 ? 6000 : 300)])]);
        tiles.push({ z, x, y, data: gzipSync(padded) });
      }
    }
  }
  return tiles;
}

const hex = (bytes: Uint8Array) => `x'${Buffer.from(bytes).toString('hex')}'`;

// The fixtures are built with the sqlite3 CLI, which is not on every machine. As in
// tile-pipeline.test.ts, the tests that need it are skipped without it — locally only:
// in CI a missing sqlite3 fails them, so a runner image change cannot quietly skip them.
let hasSqlite3 = true;
try {
  execFileSync('sqlite3', ['-version'], { stdio: 'ignore' });
} catch {
  hasSqlite3 = false;
}
const itWithSqlite3 = it.skipIf(!hasSqlite3 && !process.env.CI);

/** Run SQL through the sqlite3 CLI (stdin: the inserts run to megabytes). */
function sqlite(file: string, pageSize: number, statements: string[]): void {
  const sql = [`PRAGMA page_size = ${pageSize};`, 'BEGIN;', ...statements, 'COMMIT;'].join('\n');
  execFileSync('sqlite3', [file], { input: sql });
}

function writePlain(file: string, tiles: Tile[], pageSize: number): void {
  sqlite(file, pageSize, [
    'CREATE TABLE metadata (name text, value text);',
    'CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);',
    'CREATE UNIQUE INDEX tile_index on tiles (zoom_level, tile_column, tile_row);',
    // Reversed, so rowid order is not zoom order and the index must be used.
    ...[...tiles].reverse().map(t => `INSERT INTO tiles VALUES (${t.z}, ${t.x}, ${t.y}, ${hex(t.data)});`),
  ]);
}

/**
 * tippecanoe's layout keys images by tile_id; tile-join's (`zoomKeyed`) by
 * (zoom_level, tile_id), so the same id can name different tiles at two zooms.
 */
function writeDeduplicated(file: string, tiles: Tile[], pageSize: number, zoomKeyed = false): void {
  sqlite(file, pageSize, [
    'CREATE TABLE metadata (name text, value text);',
    'CREATE TABLE map (zoom_level INTEGER, tile_column INTEGER, tile_row INTEGER, tile_id TEXT);',
    'CREATE UNIQUE INDEX map_index ON map (zoom_level, tile_column, tile_row);',
    zoomKeyed
      ? 'CREATE TABLE images (zoom_level integer, tile_data blob, tile_id text);'
      : 'CREATE TABLE images (tile_data blob, tile_id text);',
    zoomKeyed
      ? 'CREATE UNIQUE INDEX images_id ON images (zoom_level, tile_id);'
      : 'CREATE UNIQUE INDEX images_id ON images (tile_id);',
    'CREATE VIEW tiles AS SELECT map.zoom_level AS zoom_level, map.tile_column AS tile_column, ' +
      'map.tile_row AS tile_row, images.tile_data AS tile_data FROM map JOIN images ON images.tile_id = map.tile_id;',
    ...[...tiles].reverse().flatMap(t => {
      // Zoom-keyed ids repeat across zooms, as tile-join's may.
      const id = zoomKeyed ? `${t.x}-${t.y}-${'h'.repeat(40)}` : `${t.z}-${t.x}-${t.y}-${'h'.repeat(40)}`;
      return [
        `INSERT INTO map VALUES (${t.z}, ${t.x}, ${t.y}, '${id}');`,
        zoomKeyed
          ? `INSERT INTO images VALUES (${t.z}, ${hex(t.data)}, '${id}');`
          : `INSERT INTO images VALUES (${hex(t.data)}, '${id}');`,
      ];
    }),
  ]);
}

const tiles = fixtureTiles();
const z9 = tiles.filter(t => t.z === 9);

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-mbtiles-'));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function sortTiles<T extends { x: number; y: number }>(list: T[]): T[] {
  return [...list].sort((a, b) => a.x - b.x || a.y - b.y);
}

describe('readZoomTiles', () => {
  for (const pageSize of [512, 4096]) {
    itWithSqlite3(`reads one zoom from a plain tiles table (page size ${pageSize})`, async () => {
      const file = path.join(dir, `plain-${pageSize}.mbtiles`);
      writePlain(file, tiles, pageSize);
      const { read, reads, size } = readerFor(file);
      const got = await readZoomTiles(read, 9);
      expect(sortTiles(got).map(t => [t.x, t.y, Buffer.from(t.data).toString('hex')])).toEqual(
        sortTiles(z9).map(t => [t.x, t.y, Buffer.from(t.data).toString('hex')])
      );
      // The point of the exercise: nowhere near the whole file.
      const bytesRead = reads.reduce((a, [s, e]) => a + e - s + 1, 0);
      expect(bytesRead).toBeLessThan(size / 4);
      // Each z9 tile overflows into a run of pages (≈12 at 512 bytes): read
      // ahead, a tile costs a few requests, not one per page.
      expect(reads.length).toBeLessThan(z9.length * 6);
    });

    itWithSqlite3(`reads one zoom from tippecanoe's map/images layout (page size ${pageSize})`, async () => {
      const file = path.join(dir, `dedup-${pageSize}.mbtiles`);
      writeDeduplicated(file, tiles, pageSize);
      const { read } = readerFor(file);
      const got = await readZoomTiles(read, 9);
      expect(sortTiles(got).map(t => [t.x, t.y, Buffer.from(t.data).toString('hex')])).toEqual(
        sortTiles(z9).map(t => [t.x, t.y, Buffer.from(t.data).toString('hex')])
      );
      expect(await readZoomTiles(read, 10)).toHaveLength(64);
      expect(await readZoomTiles(read, 8)).toEqual([]);
    });

    itWithSqlite3(`reads one zoom from tile-join's zoom-keyed map/images layout (page size ${pageSize})`, async () => {
      const file = path.join(dir, `dedup-zoom-${pageSize}.mbtiles`);
      writeDeduplicated(file, tiles, pageSize, true);
      const { read } = readerFor(file);
      const got = await readZoomTiles(read, 9);
      expect(sortTiles(got).map(t => [t.x, t.y, Buffer.from(t.data).toString('hex')])).toEqual(
        sortTiles(z9).map(t => [t.x, t.y, Buffer.from(t.data).toString('hex')])
      );
      expect(await readZoomTiles(read, 10)).toHaveLength(64);
    });
  }

  it('refuses a file that is not SQLite', async () => {
    const bytes = new Uint8Array(200);
    await expect(readZoomTiles(async (s: number, e: number) => bytes.subarray(s, e + 1), 9)).rejects.toThrow(
      /^the schema: not an SQLite/
    );
  });

  itWithSqlite3('names the tile it was reading when a read fails', async () => {
    const file = path.join(dir, 'dedup-zoom-failing.mbtiles');
    writeDeduplicated(file, tiles, 4096, true);
    const { read, reads } = readerFor(file);
    await readZoomTiles(read, 9);
    // The last read of a whole pass is the last tile's data: fail that one.
    const failAt = reads.length - 1;
    let n = 0;
    const failing = async (start: number, end: number) => {
      if (n++ === failAt) throw new Error('range request to data.example failed after 5 attempts: fetch failed');
      return read(start, end);
    };
    await expect(readZoomTiles(failing, 9)).rejects.toThrow(
      /^tile 9\/\d+\/\d+ \(TMS\): range request to data\.example failed after 5 attempts: fetch failed$/
    );
  });
});

describe('readMetadata', () => {
  itWithSqlite3('reads every metadata row as text', async () => {
    const file = path.join(dir, 'metadata.mbtiles');
    const long = 'x'.repeat(3000); // overflows a 512-byte page
    sqlite(file, 512, [
      'CREATE TABLE metadata (name text, value text);',
      "INSERT INTO metadata VALUES ('format', 'png');",
      "INSERT INTO metadata VALUES ('minzoom', 8);",
      `INSERT INTO metadata VALUES ('description', '${long}');`,
      "INSERT INTO metadata VALUES ('empty', NULL);",
      'CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob);',
    ]);
    const { read, reads, size } = readerFor(file);
    expect(await readMetadata(read)).toEqual({ format: 'png', minzoom: '8', description: long, empty: '' });
    expect(reads.reduce((a, [s, e]) => a + e - s + 1, 0)).toBeLessThanOrEqual(size);
  });

  itWithSqlite3('refuses a database with no metadata table', async () => {
    const file = path.join(dir, 'no-metadata.mbtiles');
    sqlite(file, 4096, ['CREATE TABLE tiles (zoom_level integer);']);
    await expect(readMetadata(readerFor(file).read)).rejects.toThrow(/no metadata table/);
  });
});

describe('httpRangeReader', () => {
  it('asks for the range and refuses a server that ignores it', async () => {
    const calls: Array<{ url: string; range: string }> = [];
    const ok = httpRangeReader('https://x/a.mbtiles', (async (
      url: string,
      init: { headers: Record<string, string> }
    ) => {
      calls.push({ url, range: init.headers.Range });
      return { status: 206, arrayBuffer: async () => new Uint8Array(4).buffer };
    }) as unknown as typeof fetch);
    expect(await ok(10, 13)).toHaveLength(4);
    expect(calls).toEqual([{ url: 'https://x/a.mbtiles', range: 'bytes=10-13' }]);

    const waits: number[] = [];
    let cancelled = 0;
    const ignored = httpRangeReader(
      'https://x/a.mbtiles',
      (async () => ({
        status: 200,
        body: {
          cancel: async () => {
            cancelled++;
          },
        },
        arrayBuffer: async () => new Uint8Array(4).buffer,
      })) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    await expect(ignored(10, 13)).rejects.toThrow(/HTTP 200/);
    expect(waits).toEqual([5000, 10000, 20000, 40000]);
    // Every 200, the last one included, is closed unread.
    expect(cancelled).toBe(5);
  });

  it('retries a 200 (the edge ignored the Range) and takes the 206 that follows', async () => {
    let calls = 0;
    const flaky = httpRangeReader(
      'https://x/a.mbtiles',
      (async () => {
        calls++;
        if (calls === 1) return { status: 200, arrayBuffer: async () => new Uint8Array(1000).buffer };
        return { status: 206, arrayBuffer: async () => new Uint8Array(4).buffer };
      }) as unknown as typeof fetch,
      async () => {}
    );
    expect(await flaky(10, 13)).toHaveLength(4);
    expect(calls).toBe(2);
  });

  it('keeps separate budgets for 429s and ignored Ranges, and closes every body but the 206 unread', async () => {
    const waits: number[] = [];
    let cancelled = 0;
    const body = {
      cancel: async () => {
        cancelled++;
      },
    };
    const statuses = [429, 200, 429, 200, 206];
    const mixed = httpRangeReader(
      'https://x/a.mbtiles',
      (async () => ({
        status: statuses.shift(),
        headers: new Headers(),
        body,
        arrayBuffer: async () => new Uint8Array(4).buffer,
      })) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    expect(await mixed(10, 13)).toHaveLength(4);
    expect(waits).toEqual([5000, 5000, 10000, 10000]);
    expect(cancelled).toBe(4);
  });

  it('keeps retrying when cancelling a failed body throws', async () => {
    let calls = 0;
    const broken = httpRangeReader(
      'https://x/a.mbtiles',
      (async () => {
        calls++;
        if (calls === 1) return { status: 200, body: { cancel: () => Promise.reject(new Error('reset')) } };
        return { status: 206, arrayBuffer: async () => new Uint8Array(4).buffer };
      }) as unknown as typeof fetch,
      async () => {}
    );
    expect(await broken(10, 13)).toHaveLength(4);
  });

  it('retries a network error and a 5xx with backoff, then takes the 206', async () => {
    const waits: number[] = [];
    let cancelled = 0;
    const answers: Array<number | Error> = [
      new TypeError('fetch failed'),
      503,
      new TypeError('fetch failed'),
      502,
      206,
    ];
    const flaky = httpRangeReader(
      'https://data.example/cdt/contours.mbtiles',
      (async () => {
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return {
          status: next,
          headers: new Headers(),
          body: {
            cancel: async () => {
              cancelled++;
            },
          },
          arrayBuffer: async () => new Uint8Array(4).buffer,
        };
      }) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    expect(await flaky(10, 13)).toHaveLength(4);
    expect(waits).toEqual([5000, 10000, 20000, 40000]);
    // Each 5xx body is closed unread; the 206 is not.
    expect(cancelled).toBe(2);
  });

  it('honours Retry-After on a 503', async () => {
    const waits: number[] = [];
    const statuses = [503, 206];
    const busy = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => ({
        status: statuses.shift(),
        headers: new Headers({ 'Retry-After': '2' }),
        arrayBuffer: async () => new Uint8Array(4).buffer,
      })) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    expect(await busy(10, 13)).toHaveLength(4);
    expect(waits).toEqual([2000]);
  });

  it('gives up on a lasting network error, naming the host, path, bytes and cause', async () => {
    const waits: number[] = [];
    let calls = 0;
    const down = httpRangeReader(
      'https://data.example/cdt/contours.mbtiles',
      (async () => {
        calls++;
        throw new TypeError('fetch failed', { cause: new Error('read ECONNRESET') });
      }) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    await expect(down(10, 13)).rejects.toThrow(
      'range request to data.example /cdt/contours.mbtiles bytes 10-13 request failed after 5 attempts: fetch failed (read ECONNRESET)'
    );
    expect(calls).toBe(5);
    expect(waits).toEqual([5000, 10000, 20000, 40000]);
  });

  it('gives up on a lasting 5xx, naming the host', async () => {
    let calls = 0;
    const broken = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => {
        calls++;
        return { status: 500, headers: new Headers() };
      }) as unknown as typeof fetch,
      async () => {}
    );
    await expect(broken(10, 13)).rejects.toThrow(
      'range request to data.example /a.mbtiles bytes 10-13 → HTTP 500 (expected 206)'
    );
    expect(calls).toBe(5);
  });

  it('never retries a 404', async () => {
    let calls = 0;
    const missing = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => {
        calls++;
        return { status: 404, headers: new Headers() };
      }) as unknown as typeof fetch,
      async () => {
        throw new Error('should not wait');
      }
    );
    await expect(missing(10, 13)).rejects.toThrow(/data\.example .* → HTTP 404/);
    expect(calls).toBe(1);
  });

  it('caps Retry-After at a minute, on a 5xx and a 429', async () => {
    const waits: number[] = [];
    const answers = [503, 429, 206];
    const busy = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => ({
        status: answers.shift(),
        headers: new Headers({ 'Retry-After': '3600' }),
        arrayBuffer: async () => new Uint8Array(4).buffer,
      })) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    expect(await busy(10, 13)).toHaveLength(4);
    expect(waits).toEqual([MAX_RETRY_AFTER_MS, MAX_RETRY_AFTER_MS]);
  });

  it('retries a body cut off mid-read, naming the request when it keeps failing', async () => {
    let calls = 0;
    const cutOff = () => Promise.reject(new TypeError('terminated', { cause: new Error('other side closed') }));
    const flaky = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => {
        calls++;
        return {
          status: 206,
          headers: new Headers(),
          arrayBuffer: calls === 1 ? cutOff : async () => new Uint8Array(4).buffer,
        };
      }) as unknown as typeof fetch,
      async () => {}
    );
    expect(await flaky(10, 13)).toHaveLength(4);
    expect(calls).toBe(2);

    const always = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => ({ status: 206, headers: new Headers(), arrayBuffer: cutOff })) as unknown as typeof fetch,
      async () => {}
    );
    await expect(always(10, 13)).rejects.toThrow(
      'range request to data.example /a.mbtiles bytes 10-13 body read failed after 5 attempts: terminated (other side closed)'
    );
  });

  it('gives each attempt a timeout signal, and retries an attempt that times out', async () => {
    const signals: AbortSignal[] = [];
    let calls = 0;
    const slow = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async (_url: string, init: { signal: AbortSignal }) => {
        signals.push(init.signal);
        calls++;
        if (calls === 1) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
        return { status: 206, headers: new Headers(), arrayBuffer: async () => new Uint8Array(4).buffer };
      }) as unknown as typeof fetch,
      async () => {},
      { attemptTimeoutMs: 1000 }
    );
    expect(await slow(10, 13)).toHaveLength(4);
    expect(calls).toBe(2);
    expect(signals.every(signal => signal instanceof AbortSignal)).toBe(true);
    expect(signals[0]).not.toBe(signals[1]);
  });

  it('fails at once on an error that is not a network failure', async () => {
    let calls = 0;
    const bad = httpRangeReader(
      'not a url',
      (async () => {
        calls++;
        throw new TypeError('Failed to parse URL from not a url', { cause: new TypeError('Invalid URL') });
      }) as unknown as typeof fetch,
      async () => {
        throw new Error('should not wait');
      }
    );
    await expect(bad(10, 13)).rejects.toThrow(
      'range request to not a url bytes 10-13 request failed: Failed to parse URL from not a url (Invalid URL)'
    );
    expect(calls).toBe(1);
  });

  it('shares one budget between network errors and 5xx, apart from 429s', async () => {
    const waits: number[] = [];
    const answers: Array<number | Error> = [
      429,
      new TypeError('fetch failed'),
      503,
      429,
      new TypeError('fetch failed'),
      502,
      new TypeError('fetch failed'),
    ];
    let calls = 0;
    const flaky = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => {
        calls++;
        const next = answers.shift() ?? 206;
        if (next instanceof Error) throw next;
        return { status: next, headers: new Headers(), arrayBuffer: async () => new Uint8Array(4).buffer };
      }) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
      }
    );
    // Four transient retries (5, 10, 20, 40 s) and two 429s (5, 10 s): the fifth
    // transient failure is one too many.
    await expect(flaky(10, 13)).rejects.toThrow(/request failed after 7 attempts: fetch failed$/);
    expect(waits).toEqual([5000, 5000, 10000, 10000, 20000, 40000]);
    expect(calls).toBe(7);
  });

  it('says how many attempts a lasting 5xx took', async () => {
    const broken = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => ({ status: 503, headers: new Headers() })) as unknown as typeof fetch,
      async () => {}
    );
    await expect(broken(10, 13)).rejects.toThrow('→ HTTP 503 (expected 206) after 5 attempts');
  });

  it('gives up with a message once a wait would pass the deadline', async () => {
    let clock = 0;
    const waits: number[] = [];
    const down = httpRangeReader(
      'https://data.example/a.mbtiles',
      (async () => {
        throw new TypeError('fetch failed');
      }) as unknown as typeof fetch,
      async (ms: number) => {
        waits.push(ms);
        clock += ms;
      },
      { now: () => clock, deadline: 20_000 }
    );
    await expect(down(10, 13)).rejects.toThrow(
      'range request to data.example /a.mbtiles bytes 10-13 out of time to retry after 3 attempts (last: request failed: fetch failed)'
    );
    // 5 s and 10 s fit in 20 s; the next 20 s wait would not.
    expect(waits).toEqual([5000, 10000]);
  });
});

describe('fetchWithRetries', () => {
  it('hands a non-retried answer to read, and passes on read errors unretried', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return { status: 404, headers: new Headers() };
    }) as unknown as typeof fetch;
    const status = await fetchWithRetries('https://data.example/x/manifest.json', { fetchFn }, async res => res.status);
    expect(status).toBe(404);
    await expect(
      fetchWithRetries('https://data.example/x/manifest.json', { fetchFn }, async () => {
        throw new SyntaxError('Unexpected token');
      })
    ).rejects.toThrow('Unexpected token');
    expect(calls).toBe(2);
  });

  it('does not retry a 200 unless asked to', async () => {
    let calls = 0;
    const body = await fetchWithRetries(
      'https://data.example/x/manifest.json',
      {
        fetchFn: (async () => {
          calls++;
          return { status: 200, headers: new Headers(), json: async () => ({ files: [] }) };
        }) as unknown as typeof fetch,
      },
      async res => res.json()
    );
    expect(body).toEqual({ files: [] });
    expect(calls).toBe(1);
  });
});

describe('readPrefix', () => {
  it('reads the first bytes across chunks and cancels the rest unread', async () => {
    let pulled = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled++;
          controller.enqueue(
            Uint8Array.from([pulled, pulled, pulled, pulled, pulled, pulled, pulled, pulled, pulled, pulled])
          );
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 }
    );
    const head = await readPrefix(new Response(stream, { status: 200 }), 16);
    expect([...head]).toEqual([...Array(10).fill(1), ...Array(6).fill(2)]);
    expect(pulled).toBe(2);
    expect(cancelled).toBe(true);
  });

  it('returns what there is of a short or empty body', async () => {
    expect([...(await readPrefix(new Response(Uint8Array.from([1, 2, 3])), 16))]).toEqual([1, 2, 3]);
    expect(await readPrefix(new Response(null), 16)).toHaveLength(0);
  });

  it('waits out a 429, honouring Retry-After, then gives up', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    let calls = 0;
    const limited = httpRangeReader(
      'https://x/a.mbtiles',
      (async () => {
        calls++;
        if (calls === 1) return { status: 429, headers: new Headers({ 'Retry-After': '3' }) };
        if (calls === 2) return { status: 429, headers: new Headers() };
        return { status: 206, arrayBuffer: async () => new Uint8Array(4).buffer };
      }) as unknown as typeof fetch,
      sleep
    );
    expect(await limited(10, 13)).toHaveLength(4);
    expect(waits).toEqual([3000, 10000]);

    const always = httpRangeReader(
      'https://x/a.mbtiles',
      (async () => ({
        status: 429,
        headers: new Headers(),
      })) as unknown as typeof fetch,
      sleep
    );
    await expect(always(10, 13)).rejects.toThrow(/HTTP 429/);
  });
});

describe('schema parsing', () => {
  it('reads table and index columns', () => {
    expect(
      tableColumns(
        'CREATE TABLE tiles (zoom_level integer, tile_column integer, tile_row integer, tile_data blob)'
      ).map(c => c.name)
    ).toEqual(['zoom_level', 'tile_column', 'tile_row', 'tile_data']);
    expect(tableColumns('CREATE TABLE t (id INTEGER PRIMARY KEY, v text, PRIMARY KEY (id))')).toEqual([
      { name: 'id', rowidAlias: true },
      { name: 'v', rowidAlias: false },
    ]);
    expect(indexColumns('CREATE UNIQUE INDEX map_index ON map (zoom_level, tile_column, tile_row)')).toEqual([
      'zoom_level',
      'tile_column',
      'tile_row',
    ]);
  });
});

describe('checkZ9Tiered', () => {
  it('passes a tile of 100 m lines, gzipped or not', () => {
    const tile = contourTile([100, 200, 1300, -100]);
    expect(checkZ9Tiered(tile)).toEqual({ ok: true, features: 4, offInterval: 0 });
    expect(checkZ9Tiered(gzipSync(tile)).ok).toBe(true);
    expect(contourElevations(tile).elevations).toEqual([100, 200, 1300, -100]);
  });

  it("reads a uint value as unsigned and an int value as two's complement", () => {
    expect(contourElevations(contourTile([2 ** 63], 'contour', 5)).elevations).toEqual([2 ** 63]);
    expect(contourElevations(contourTile([2 ** 63], 'contour', 4)).elevations).toEqual([-(2 ** 63)]);
  });

  it('fails an untiered tile, and one without the contour layer', () => {
    const untiered = checkZ9Tiered(contourTile([100, 110, 120, 150, 200]));
    expect(untiered.ok).toBe(false);
    expect(untiered.offInterval).toBe(3);
    expect(untiered.reason).toMatch(/3 of 5 features are not 100 m lines/);
    expect(checkZ9Tiered(contourTile([100], 'contour_z9')).reason).toBe('no contour layer');
  });
});
