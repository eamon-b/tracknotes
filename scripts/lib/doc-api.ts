/**
 * The Department of Conservation's API (https://api.doc.govt.nz, a key in the
 * `x-api-key` header) for what DOC's open huts and campsites layers lack:
 * whether a place is bookable, its category, its bunk or site count and its
 * page on doc.govt.nz. The portal publishes no licence of its own; DOC's
 * copyright page puts its material under CC BY 4.0 (Crown Copyright), the
 * same terms as the open data.
 *
 * The key is read from `DOC_API_KEY` only by `build-doc-trail.ts --doc-api`,
 * which writes the few fields used, for the places used, to a committed
 * snapshot beside the recipe (`data/trails/<id>/doc-api.json`); every other
 * build reads that snapshot and needs no key. Raw answers are cached under
 * `.cache/doc-api/`.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { DocFeature } from './doc-open-data.js';
import { toNztm } from './nztm.js';

export const DOC_API_BASE = 'https://api.doc.govt.nz';

export type DocPlaceKind = 'hut' | 'campsite';

/** One entry of `/v2/huts` or `/v2/campsites`: NZTM x/y. */
export interface DocApiSummary {
  assetId: number;
  name: string;
  status: string | null;
  region: string | null;
  x: number;
  y: number;
}

/** The fields of a `/v2/<kind>s/<assetId>/detail` answer a description uses. */
export interface DocApiPlace {
  assetId: number;
  /** DOC's name in the API, which may differ from the open data's. */
  name: string;
  /** `hutCategory` or `campsiteCategory`: "Great Walk", "Serviced", "Standard", … */
  category: string | null;
  bookable: boolean | null;
  /** Bunks for a hut; powered plus unpowered sites for a campsite. Null when DOC gives none. */
  count: number | null;
  /** The page's permanent link on doc.govt.nz. */
  url: string | null;
  status: string | null;
  matchedBy: 'assetId' | 'name';
}

/** A DOC place the API has no record of, kept so a rebuild without the key knows it was looked for. */
export interface DocApiUnmatched {
  unmatched: string;
}

export interface DocApiSnapshot {
  fetchedAt: string;
  /** By `docPlaceKey`. */
  places: Record<string, DocApiPlace | DocApiUnmatched>;
}

/** The snapshot key of an open-data place: its asset id, else its name as DOC published it. */
export function docPlaceKey(feature: Pick<DocFeature, 'assetId' | 'rawName'>, kind: DocPlaceKind): string {
  return `${kind}:${feature.assetId ?? feature.rawName}`;
}

/** A name folded for matching: no macrons, case, punctuation, or `hut`/`campsite`/`bivvy` words. */
export function foldPlaceName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(hut|huts|campsite|campsites|bivvy|bivouac|great walk|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** How far apart an open-data place and an API record of the same name may be. */
export const NAME_MATCH_MAX_M = 500;

/**
 * The API record of an open-data place: the one with its asset id (the open
 * data's `SortField`), else the nearest one within `NAME_MATCH_MAX_M` whose
 * folded name is the same. Null when neither finds one.
 */
export function matchDocApiAsset(
  feature: Pick<DocFeature, 'assetId' | 'name' | 'lines'>,
  summaries: DocApiSummary[]
): { summary: DocApiSummary; matchedBy: 'assetId' | 'name' } | null {
  if (feature.assetId !== null && feature.assetId !== undefined) {
    const byId = summaries.find(s => s.assetId === feature.assetId);
    if (byId) return { summary: byId, matchedBy: 'assetId' };
  }
  const [lon, lat] = feature.lines[0][0];
  const p = toNztm(lat, lon);
  const folded = foldPlaceName(feature.name);
  let best: DocApiSummary | null = null;
  let bestD = Infinity;
  for (const s of summaries) {
    if (foldPlaceName(s.name) !== folded) continue;
    const d = Math.hypot(s.x - p.x, s.y - p.y);
    if (d < bestD) [best, bestD] = [s, d];
  }
  return best && bestD <= NAME_MATCH_MAX_M ? { summary: best, matchedBy: 'name' } : null;
}

/** The fields kept from a detail answer. */
export function pickDocApiPlace(
  kind: DocPlaceKind,
  raw: Record<string, unknown>,
  matchedBy: DocApiPlace['matchedBy']
): DocApiPlace {
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
  let count: number | null;
  if (kind === 'hut') {
    count = num(raw.numberOfBunks);
  } else {
    const powered = num(raw.numberOfPoweredSites);
    const unpowered = num(raw.numberOfUnpoweredSites);
    count = powered === null && unpowered === null ? null : (powered ?? 0) + (unpowered ?? 0);
  }
  const url = str(raw.staticLink);
  return {
    assetId: Number(raw.assetId),
    name: str(raw.name) ?? '',
    category: str(kind === 'hut' ? raw.hutCategory : raw.campsiteCategory),
    bookable: typeof raw.bookable === 'boolean' ? raw.bookable : null,
    count: count !== null && count > 0 ? count : null,
    url: url && /^https:\/\/www\.doc\.govt\.nz\//.test(url) ? url : null,
    status: str(raw.status),
    matchedBy,
  };
}

/** What the API adds after the open data's sentences: booking, then the DOC page. */
export function docApiSentences(place: DocApiPlace): string[] {
  const out: string[] = [];
  if (place.bookable === true) out.push('Bookable.');
  else if (place.bookable === false) out.push('Not bookable: first come, first served.');
  // Last, without a full stop: the URL is linkified as the text's final word.
  if (place.url) out.push(`DOC page: ${place.url}`);
  return out;
}

export function isUnmatched(entry: DocApiPlace | DocApiUnmatched | undefined): entry is DocApiUnmatched {
  return entry !== undefined && 'unmatched' in entry;
}

/** The key for `--doc-api`, from the environment only: never logged or written anywhere. */
export function docApiKeyFromEnv(): string {
  const key = process.env.DOC_API_KEY?.trim();
  if (!key) throw new Error('--doc-api needs the DOC API key in DOC_API_KEY');
  return key;
}

/** GET a DOC API path as JSON, cached under `cacheFile`; null on a 404. */
async function getJson(apiPath: string, key: string, cacheFile: string, maxAgeDays: number): Promise<unknown | null> {
  if (fs.existsSync(cacheFile)) {
    const ageDays = (Date.now() - fs.statSync(cacheFile).mtimeMs) / 86_400_000;
    if (ageDays <= maxAgeDays) return JSON.parse(fs.readFileSync(cacheFile, 'utf-8'));
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${DOC_API_BASE}${apiPath}`, { headers: { 'x-api-key': key } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as unknown;
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, JSON.stringify(body));
      return body;
    } catch (err) {
      if (attempt >= 4) throw new Error(`DOC API ${apiPath}: ${(err as Error).message}`, { cause: err });
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
    }
  }
}

/** A client over the cache, for one `--doc-api` run. */
export class DocApi {
  private summaries = new Map<DocPlaceKind, DocApiSummary[]>();

  constructor(
    private key: string,
    private cacheDir: string,
    private maxAgeDays = 30
  ) {}

  async list(kind: DocPlaceKind): Promise<DocApiSummary[]> {
    const have = this.summaries.get(kind);
    if (have) return have;
    const body = await getJson(`/v2/${kind}s`, this.key, path.join(this.cacheDir, `${kind}s.json`), this.maxAgeDays);
    if (!Array.isArray(body)) throw new Error(`DOC API /v2/${kind}s: not a list`);
    const list = body as DocApiSummary[];
    this.summaries.set(kind, list);
    return list;
  }

  async detail(kind: DocPlaceKind, assetId: number): Promise<Record<string, unknown> | null> {
    const body = await getJson(
      `/v2/${kind}s/${assetId}/detail`,
      this.key,
      path.join(this.cacheDir, `${kind}s`, `${assetId}.json`),
      this.maxAgeDays
    );
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : null;
  }

  /** The snapshot entry for an open-data place. */
  async lookup(feature: DocFeature, kind: DocPlaceKind): Promise<DocApiPlace | DocApiUnmatched> {
    const match = matchDocApiAsset(feature, await this.list(kind));
    if (!match) return { unmatched: `no DOC API ${kind} with asset id ${feature.assetId} or this name nearby` };
    const raw = await this.detail(kind, match.summary.assetId);
    if (!raw) return { unmatched: `DOC API has no detail for ${kind} ${match.summary.assetId}` };
    return pickDocApiPlace(kind, raw, match.matchedBy);
  }
}
