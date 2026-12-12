/**
 * The Department of Conservation's open spatial data (CC BY 4.0, "Crown
 * Copyright: Department of Conservation Te Papa Atawhai"): track centrelines,
 * huts and campsites, as ArcGIS feature services on DOC's open data hub
 * (https://doc-deptconservation.opendata.arcgis.com/).
 *
 * Each layer is fetched whole (a few thousand features), in WGS84, and cached
 * under `.cache/doc/` so a trail can be rebuilt offline and every trail of a
 * run sees the same snapshot. Attributes come as `CharNameN`/`CharValueN`
 * pairs; `attrs` pivots them into a plain record (`WEB_HUT_BUNKS`, …).
 *
 * The older `DOC_Tracks_EAM`, `DOC_Huts` and `DOC_Campsites` services are
 * marked deprecated since DOC's April 2026 URL changes: do not switch back.
 */

import * as fs from 'fs';
import * as path from 'path';
import { docApiSentences, type DocApiPlace } from './doc-api.js';

export const DOC_SERVICES = 'https://services1.arcgis.com/3JjYDyG3oajxU6HO/arcgis/rest/services';

export const DOC_LAYERS = {
  tracks: 'DOC_Tracks_Open_Data',
  huts: 'DOC_Huts_Open_Data',
  campsites: 'DOC_Campsites_Open_Data',
} as const;

export type DocLayer = keyof typeof DOC_LAYERS;

export const DOC_ATTRIBUTION = 'Crown Copyright: Department of Conservation Te Papa Atawhai';

/** [lon, lat] as GeoJSON has it. */
export type LonLat = [number, number];

export interface DocFeature {
  objectId: number;
  /** DOC's name without a trailing third-party code (`Lyell Saddle Hut 3PO` → `Lyell Saddle Hut`). */
  name: string;
  /** DOC's name as published. */
  rawName: string;
  /**
   * `owned` or `managed` for a hut DOC lists with a `3PO` or `3PM` suffix:
   * one a third party owns or runs (the Old Ghost Road trust's huts), not DOC.
   */
  thirdParty?: 'owned' | 'managed';
  flocId: string | null;
  /**
   * DOC's asset id (the layer's `SortField`), the `assetId` of the same place
   * in DOC's API. Null when the layer has none.
   */
  assetId: number | null;
  subType: string | null;
  attrs: Record<string, string>;
  /** Track parts (a MultiLineString has several), or one point for a hut or campsite. */
  lines: LonLat[][];
}

export interface DocSnapshot {
  layer: DocLayer;
  fetchedAt: string;
  features: DocFeature[];
}

interface GeoJsonFeature {
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates: unknown } | null;
}

function pivot(props: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(props)) {
    const m = key.match(/^CharName(\d+)$/);
    if (!m || typeof value !== 'string') continue;
    const v = props[`CharValue${m[1]}`];
    if (v !== null && v !== undefined && v !== '') out[value] = String(v);
  }
  return out;
}

function toFeature(f: GeoJsonFeature): DocFeature | null {
  const p = f.properties;
  const g = f.geometry;
  if (!g) return null;
  let lines: LonLat[][];
  if (g.type === 'LineString') lines = [g.coordinates as LonLat[]];
  else if (g.type === 'MultiLineString') lines = g.coordinates as LonLat[][];
  else if (g.type === 'Point') lines = [[g.coordinates as LonLat]];
  else return null;
  return {
    objectId: Number(p.OBJECTID),
    ...splitName(String(p.TechObjectName ?? '').trim()),
    flocId: typeof p.FlocID === 'string' ? p.FlocID : null,
    assetId: typeof p.SortField === 'number' ? p.SortField : null,
    subType: typeof p.SubObjectType === 'string' ? p.SubObjectType : null,
    attrs: pivot(p),
    lines: lines.map(line => line.map(([lon, lat]) => [round6(lon), round6(lat)] as LonLat)),
  };
}

/** DOC's name, and the name and third-party code it carries (`Lyell Saddle Hut 3PO`). */
export function splitName(rawName: string): Pick<DocFeature, 'name' | 'rawName' | 'thirdParty'> {
  const code = rawName.match(/\s+3P([OM0])$/);
  const name = cleanName(code ? rawName.slice(0, code.index) : rawName);
  if (!code) return { name, rawName };
  return { name, rawName, thirdParty: code[1] === 'M' ? 'managed' : 'owned' };
}

/**
 * DOC's asset-register tags off a name: a leading `{}` (`{} Anchorage Hut`) or
 * `T3:` (`T3: Arete Hut`), a trailing `XX` (`Camp Bay Campsite XX`),
 * `(H)`, `(TNC)`, `(RTMT)`, an asset number or year in brackets
 * (`Pouakai Hut (404823) 2025`, `Mintaro Hut (2021)`) and a trailing year
 * (`Powell Hut 2019`). Brackets that are part of the name stay
 * (`Christopher (Ada) Cullers Hut`, `Te Puke (Te Pukeohikarua) Hut`).
 */
export function cleanName(name: string): string {
  return name
    .replace(/^\{\}\s*/, '')
    .replace(/^T\d:?\s+/, '')
    .replace(/\s+XX$/, '')
    .replace(/\s*\((?:H|TNC|RTMT|\d{4,})\)/g, '')
    .replace(/\s+(?:19|20)\d\d$/, '')
    .trim();
}

function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

async function fetchPage(layer: DocLayer, offset: number): Promise<GeoJsonFeature[]> {
  const params = new URLSearchParams({
    where: '1=1',
    outFields: '*',
    outSR: '4326',
    f: 'geojson',
    orderByFields: 'OBJECTID',
    resultOffset: String(offset),
    resultRecordCount: '1000',
  });
  const url = `${DOC_SERVICES}/${DOC_LAYERS[layer]}/FeatureServer/0/query?${params}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { features?: GeoJsonFeature[]; error?: { message: string } };
      if (!body.features) throw new Error(body.error?.message ?? 'no features in answer');
      return body.features;
    } catch (err) {
      if (attempt >= 4) throw new Error(`DOC ${layer} offset ${offset}: ${(err as Error).message}`, { cause: err });
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt));
    }
  }
}

/** The whole layer, from the cache when it is younger than `maxAgeDays`. */
export async function loadDocLayer(layer: DocLayer, cacheDir: string, maxAgeDays = 30): Promise<DocSnapshot> {
  const file = path.join(cacheDir, `${layer}.json`);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, 'utf-8')) as DocSnapshot;
    const ageDays = (Date.now() - Date.parse(cached.fetchedAt)) / 86_400_000;
    // A cache written before names were split has only `name`, as DOC published it;
    // one written before asset ids were kept lacks them, which the huts and campsites need.
    const lacksAssetIds = layer !== 'tracks' && cached.features.some(f => !('assetId' in f));
    if (ageDays <= maxAgeDays && !lacksAssetIds) {
      return { ...cached, features: cached.features.map(f => ({ ...f, ...splitName(f.rawName ?? f.name) })) };
    }
  }
  const raw: GeoJsonFeature[] = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await fetchPage(layer, offset);
    raw.push(...page);
    if (page.length < 1000) break;
  }
  const snapshot: DocSnapshot = {
    layer,
    fetchedAt: new Date().toISOString(),
    features: raw.map(toFeature).filter((f): f is DocFeature => f !== null),
  };
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(snapshot));
  return snapshot;
}

const FACILITY_WORDS: [RegExp, string][] = [
  [/^Toilets - flush$/i, 'flush toilets'],
  [/^Toilets - non-flush$/i, 'non-flush toilets'],
  [/^Water from tap - not treated$/i, 'untreated tap water'],
  [/^Water from tap - treated$/i, 'treated tap water'],
  [/^Water from stream$/i, 'water from a stream'],
  [/^Water from lake$/i, 'water from a lake'],
  [/^Water supply$/i, 'water supply'],
  [/^Non-powered\/tent sites$/i, 'tent sites'],
  [/^Shelter for cooking$/i, 'cooking shelter'],
];

/**
 * DOC's facility list as a phrase: "Cooking, Heating, Water from tap - not
 * treated, Water boil before use" → "cooking, heating, untreated tap water
 * (DOC advises boiling)". Factual: it reports what DOC lists.
 */
export function facilitiesPhrase(list: string | undefined): string | null {
  if (!list) return null;
  const items = list
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
  const boil = items.some(s => /boil before use/i.test(s));
  const words = items
    .filter(s => !/boil before use/i.test(s))
    .map(s => FACILITY_WORDS.find(([re]) => re.test(s))?.[1] ?? s.toLowerCase());
  if (words.length === 0) return null;
  return words.join(', ') + (boil ? ' (DOC advises boiling the water)' : '');
}

/**
 * A one-paragraph description of a DOC hut or campsite from its attributes,
 * with what DOC's API adds (`api`): its count (preferred to the open data's,
 * which is kept only where the API has none), its category where the open
 * data has none, whether it is bookable, and its DOC page.
 */
export function describeDocPlace(feature: DocFeature, kind: 'hut' | 'campsite', api?: DocApiPlace): string {
  const parts: string[] = [];
  if (kind === 'hut') {
    const subType = feature.subType ?? (api?.category ? `${api.category} Hut` : null);
    const category = feature.thirdParty
      ? `hut ${feature.thirdParty} by a third party, not DOC`
      : subType
        ? `DOC ${subType.replace(/ Hut$/, '').toLowerCase()} hut`
        : 'DOC hut';
    // The API's count first (it is what DOC's pages show); DOC's open data writes `0 each` where it has none.
    const bunks = api?.count ?? feature.attrs.WEB_HUT_BUNKS?.match(/^([1-9]\d*)/)?.[1];
    parts.push(bunks ? `${capitalise(category)}, ${bunks} bunks.` : `${capitalise(category)}.`);
    const facilities = facilitiesPhrase(feature.attrs.WEB_FACILITIES_HUT);
    if (facilities) parts.push(`Facilities: ${facilities}.`);
  } else {
    const category = feature.attrs.WEB_CATEGORY_CAMP ?? feature.subType ?? api?.category;
    const sites =
      api?.count ??
      Number(feature.attrs.WEB_NUM_SITES_NON_POWER ?? '0') + Number(feature.attrs.WEB_NUM_SITES_POWER ?? '0');
    const head = category ? `DOC ${category.toLowerCase()} campsite` : 'DOC campsite';
    parts.push(sites > 0 ? `${capitalise(head)}, ${sites} sites.` : `${capitalise(head)}.`);
    const facilities = facilitiesPhrase(feature.attrs.WEB_FACILITIES_CAMP);
    if (facilities) parts.push(`Facilities: ${facilities}.`);
  }
  if (api) parts.push(...docApiSentences(api));
  return parts.join(' ');
}

function capitalise(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
