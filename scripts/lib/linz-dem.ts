/**
 * Heights from LINZ's New Zealand Contour-Interpolated 8m DEM (CC BY 4.0,
 * Toitū Te Whenua Land Information New Zealand), read straight out of the
 * public Cloud-Optimised GeoTIFFs in the `nz-elevation` bucket with HTTP range
 * requests: only the blocks a route's bounding box covers are downloaded.
 *
 * Why this model and not Copernicus GLO-30 (`dem-sampler.ts`): GLO-30 is a
 * surface model, and most New Zealand tracks run under beech and podocarp
 * canopy it reads as ground. The 8 m DEM is interpolated from Topo50's 20 m
 * contours, so it is bare earth and covers the whole country, Fiordland and
 * Rakiura included (the national 1 m LiDAR DEM has holes there). LINZ calls it
 * suitable for cartographic visualisation; callers smooth it as the Australian
 * open-data trails smooth GLO-30.
 *
 * The tiles are NZ Topo50 sheets in NZTM2000 (EPSG:2193); the STAC item of each
 * gives its WGS84 bbox, and the item index is cached on disk after the first run.
 */

import * as fs from 'fs';
import * as path from 'path';
import { fromUrl, type GeoTIFFImage } from 'geotiff';
import { toNztm } from './nztm.js';

export const LINZ_DEM_8M_BASE =
  'https://nz-elevation.s3-ap-southeast-2.amazonaws.com/new-zealand/new-zealand-contour/dem_8m/2193';

export const LINZ_DEM_ATTRIBUTION =
  'Elevation from the New Zealand Contour-Interpolated 8m DEM, sourced from the LINZ Data Service and licensed by Toitū Te Whenua Land Information New Zealand for re-use under CC BY 4.0';

export interface Bbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

interface IndexEntry {
  id: string;
  bbox: [number, number, number, number];
}

interface Window {
  /** NZTM of the first pixel centre. */
  x0: number;
  y0: number;
  res: number;
  width: number;
  height: number;
  /** NZTM extent this window answers for. */
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  nodata: number | null;
  data: ArrayLike<number>;
}

async function fetchJson(url: string): Promise<unknown> {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (attempt >= 4) throw new Error(`${url}: ${(err as Error).message}`, { cause: err });
      await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
    }
  }
}

/** Every tile's id and WGS84 bbox, from the STAC collection (cached in `cacheFile`). */
export async function loadLinzDemIndex(cacheFile: string): Promise<IndexEntry[]> {
  if (fs.existsSync(cacheFile)) return JSON.parse(fs.readFileSync(cacheFile, 'utf-8')) as IndexEntry[];
  const collection = (await fetchJson(`${LINZ_DEM_8M_BASE}/collection.json`)) as {
    links: { rel: string; href: string }[];
  };
  const items = collection.links.filter(link => link.rel === 'item').map(link => link.href.replace(/^\.\//, ''));
  const entries: IndexEntry[] = [];
  const queue = [...items];
  await Promise.all(
    Array.from({ length: 16 }, async () => {
      for (let href = queue.shift(); href; href = queue.shift()) {
        const item = (await fetchJson(`${LINZ_DEM_8M_BASE}/${href}`)) as { bbox: IndexEntry['bbox'] };
        entries.push({ id: href.replace(/\.json$/, ''), bbox: item.bbox });
      }
    })
  );
  entries.sort((a, b) => a.id.localeCompare(b.id));
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(entries));
  return entries;
}

export class LinzDem {
  private readonly windows: Window[] = [];

  constructor(private readonly index: IndexEntry[]) {}

  /** Read every tile block covering `bbox` (WGS84). */
  async load(bbox: Bbox): Promise<void> {
    const tiles = this.index.filter(
      e => e.bbox[0] <= bbox.east && e.bbox[2] >= bbox.west && e.bbox[1] <= bbox.north && e.bbox[3] >= bbox.south
    );
    const corners = [
      toNztm(bbox.south, bbox.west),
      toNztm(bbox.south, bbox.east),
      toNztm(bbox.north, bbox.west),
      toNztm(bbox.north, bbox.east),
    ];
    const want = {
      minX: Math.min(...corners.map(c => c.x)) - 50,
      maxX: Math.max(...corners.map(c => c.x)) + 50,
      minY: Math.min(...corners.map(c => c.y)) - 50,
      maxY: Math.max(...corners.map(c => c.y)) + 50,
    };
    for (const tile of tiles) {
      const tiff = await fromUrl(`${LINZ_DEM_8M_BASE}/${tile.id}.tiff`);
      const image = await tiff.getImage();
      const window = await readWindow(image, want);
      if (window) this.windows.push(window);
    }
  }

  /** Height in metres, bilinear, or null where no tile answers (sea). */
  at(lat: number, lon: number): number | null {
    const { x, y } = toNztm(lat, lon);
    for (const w of this.windows) {
      if (x < w.minX || x > w.maxX || y < w.minY || y > w.maxY) continue;
      const fx = Math.min(Math.max((x - w.x0) / w.res, 0), w.width - 1.000001);
      const fy = Math.min(Math.max((w.y0 - y) / w.res, 0), w.height - 1.000001);
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const v = (cx: number, cy: number) => w.data[cy * w.width + cx];
      const corners = [v(ix, iy), v(ix + 1, iy), v(ix, iy + 1), v(ix + 1, iy + 1)];
      if (corners.some(c => !Number.isFinite(c) || (w.nodata !== null && c === w.nodata) || c < -1000)) continue;
      const dx = fx - ix;
      const dy = fy - iy;
      const top = corners[0] * (1 - dx) + corners[1] * dx;
      const bottom = corners[2] * (1 - dx) + corners[3] * dx;
      return top * (1 - dy) + bottom * dy;
    }
    return null;
  }
}

async function readWindow(
  image: GeoTIFFImage,
  want: { minX: number; minY: number; maxX: number; maxY: number }
): Promise<Window | null> {
  const [west, south, east, north] = image.getBoundingBox();
  const width = image.getWidth();
  const height = image.getHeight();
  const res = (east - west) / width;
  const minX = Math.max(west, want.minX);
  const maxX = Math.min(east, want.maxX);
  const minY = Math.max(south, want.minY);
  const maxY = Math.min(north, want.maxY);
  if (minX >= maxX || minY >= maxY) return null;
  const px0 = Math.max(0, Math.floor((minX - west) / res) - 2);
  const px1 = Math.min(width, Math.ceil((maxX - west) / res) + 2);
  const py0 = Math.max(0, Math.floor((north - maxY) / res) - 2);
  const py1 = Math.min(height, Math.ceil((north - minY) / res) + 2);
  const rasters = await image.readRasters({ window: [px0, py0, px1, py1], samples: [0] });
  const nodataRaw = image.getGDALNoData();
  return {
    x0: west + (px0 + 0.5) * res,
    y0: north - (py0 + 0.5) * res,
    res,
    width: px1 - px0,
    height: py1 - py0,
    minX,
    minY,
    maxX,
    maxY,
    nodata: nodataRaw === null ? null : Number(nodataRaw),
    data: rasters[0] as ArrayLike<number>,
  };
}
