/**
 * The lines of one layer of a Mapbox Vector Tile, and nothing else.
 *
 * The app routes over the paths its own basemap draws (`path-network.ts`), so
 * it has to read the tiles itself: MapLibre only hands back what is on screen.
 * This reads the few parts of the format that needs (line geometry, string and
 * boolean attributes of one named layer) with no dependency and no
 * `TextDecoder`, so it runs in Hermes as it does in Node.
 *
 * Attribute strings are read byte by byte: the keys and values the network
 * uses (`kind`, `path`, `private`, …) are ASCII. A name in another script
 * would come out garbled, so names are not for reading from here.
 *
 * Format: https://github.com/mapbox/vector-tile-spec/tree/master/2.1
 */

export type TileProperty = string | boolean;

export interface TileLine {
  /** Tile coordinates as `[x0, y0, x1, y1, …]`, 0..extent, y down; may overrun the edges. */
  coords: number[];
  properties: Record<string, TileProperty>;
}

export interface TileLines {
  extent: number;
  lines: TileLine[];
}

const DEFAULT_EXTENT = 4096;
const LINESTRING = 2;

class Reader {
  pos: number;

  constructor(
    private readonly buf: Uint8Array,
    start: number,
    readonly end: number
  ) {
    this.pos = start;
  }

  more(): boolean {
    return this.pos < this.end;
  }

  /** A varint. Bits past 53 are lost, which no field read here has. */
  varint(): number {
    let value = 0;
    let factor = 1;
    for (;;) {
      if (this.pos >= this.end) throw new Error('Truncated vector tile');
      const byte = this.buf[this.pos++];
      value += (byte & 0x7f) * factor;
      if (byte < 0x80) return value;
      factor *= 128;
    }
  }

  /** The bounds of a length-delimited field, as a reader over it. */
  sub(): Reader {
    const length = this.varint();
    const start = this.pos;
    if (start + length > this.end) throw new Error('Truncated vector tile');
    this.pos = start + length;
    return new Reader(this.buf, start, this.pos);
  }

  ascii(): string {
    const r = this.sub();
    let out = '';
    for (let i = r.pos; i < r.end; i++) out += String.fromCharCode(this.buf[i]);
    return out;
  }

  skip(wireType: number): void {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) this.sub();
    else if (wireType === 5) this.pos += 4;
    else throw new Error(`Unknown wire type ${wireType} in vector tile`);
  }
}

/** Run `field(number, wireType)` for each field; it returns false to have the value skipped. */
function eachField(r: Reader, field: (id: number, wireType: number) => boolean): void {
  while (r.more()) {
    const tag = r.varint();
    const wireType = tag & 7;
    if (!field(tag >>> 3, wireType)) r.skip(wireType);
  }
}

function readValue(r: Reader): TileProperty | null {
  let value: TileProperty | null = null;
  eachField(r, id => {
    if (id === 1) value = r.ascii();
    else if (id === 7) value = r.varint() !== 0;
    else return false;
    return true;
  });
  return value;
}

/** Each run of a line feature's geometry; one feature can hold several. */
function readGeometry(r: Reader): number[][] {
  const runs: number[][] = [];
  let run: number[] = [];
  let x = 0;
  let y = 0;
  while (r.more()) {
    const command = r.varint();
    const op = command & 7;
    if (op !== 1 && op !== 2) continue; // ClosePath carries no parameters
    for (let n = command >>> 3; n > 0; n--) {
      const dx = r.varint();
      const dy = r.varint();
      x += (dx >>> 1) ^ -(dx & 1);
      y += (dy >>> 1) ^ -(dy & 1);
      if (op === 1) {
        run = [];
        runs.push(run);
      }
      run.push(x, y);
    }
  }
  return runs.filter(points => points.length >= 4);
}

/**
 * Every line in `layerName`, one entry per run. An empty tile, or one without
 * the layer, has none. Throws on bytes that are not a vector tile.
 */
export function decodeTileLines(tile: Uint8Array, layerName: string): TileLines {
  const result: TileLines = { extent: DEFAULT_EXTENT, lines: [] };
  const root = new Reader(tile, 0, tile.length);
  eachField(root, id => {
    if (id !== 3) return false;
    const layer = root.sub();
    let name = '';
    let extent = DEFAULT_EXTENT;
    const keys: string[] = [];
    const values: (TileProperty | null)[] = [];
    // The key and value tables can follow the features that index them.
    const features: Reader[] = [];
    eachField(layer, field => {
      if (field === 1) name = layer.ascii();
      else if (field === 2) features.push(layer.sub());
      else if (field === 3) keys.push(layer.ascii());
      else if (field === 4) values.push(readValue(layer.sub()));
      else if (field === 5) extent = layer.varint();
      else return false;
      return true;
    });
    if (name !== layerName) return true;

    result.extent = extent;
    for (const feature of features) {
      let type = 0;
      let tags: Reader | null = null;
      let geometry: Reader | null = null;
      eachField(feature, field => {
        if (field === 2) tags = feature.sub();
        else if (field === 3) type = feature.varint();
        else if (field === 4) geometry = feature.sub();
        else return false;
        return true;
      });
      if (type !== LINESTRING || !geometry) continue;
      const properties: Record<string, TileProperty> = {};
      const tagReader = tags as Reader | null;
      while (tagReader?.more()) {
        const key = keys[tagReader.varint()];
        const value = values[tagReader.varint()];
        if (key !== undefined && value != null) properties[key] = value;
      }
      for (const coords of readGeometry(geometry)) result.lines.push({ coords, properties });
    }
    return true;
  });
  return result;
}
