/**
 * The Tracknotes basemap: one MapLibre style, drawn in two themes.
 *
 * `light` is the canopy topo — tree-canopy density in five greens on warm
 * paper, soft relief and brown contours, so forest and open ground (the bush
 * line, moorland, the tops) read at a glance. `dark` is the same map for night:
 * dark ground, canopy in deep greens, dim relief and faint contours. Both are
 * built from one layer list and a palette, so the two can never disagree about
 * what is drawn at which zoom, only about colour.
 *
 * The web (maplibre-gl under Leaflet) and the phone (MapLibre React Native,
 * online and offline) both call `buildBasemapStyle`; each passes its own
 * sources (z/x/y URLs online, `mbtiles://` files offline) and its own glyphs.
 * Platform-neutral: plain objects only, no MapLibre import.
 *
 * Sources and their schemas:
 *  - `base`: the Protomaps basemap (v4 schema: `earth`, `landuse`, `water`,
 *    `roads`, `pois`, `places`, `buildings`). Above z7 land cover comes only
 *    from OSM `landuse` kinds (`wood`, `forest`, `scrub`, `bare_rock`, ...).
 *  - `contour`: the world contours (`contour` layer, `elevation` in metres),
 *    in tiers: 100 m lines from z9, 50 m from z10, 20 m from z12, 10 m from z13
 *    (`CONTOUR_TIERS` in scripts/tile-pipeline.ts).
 *  - `canopy` (optional): tree-canopy density polygons built by
 *    scripts/build-canopy.ts — layer `canopy` with `c` = class 1..5
 *    (`CANOPY_CLASSES`), and layer `coverage`, the extent the classes were
 *    built for. Inside the coverage the classes are the only forest drawn; outside
 *    it (or with no canopy source at all) OSM wood/forest stands in.
 *  - `dem` (optional): a terrarium-encoded raster-dem for shaded relief.
 *  - `vegetation` (optional): a raster of vegetation cover, drawn only by the
 *    `vegetation` view.
 *
 * `view` picks what the ground shows, under the same water, paths and labels:
 * `topo` (the default, everything above), `relief` (bare shaded ground, for
 * reading LiDAR terrain), `vegetation` (the vegetation raster over that relief) or
 * `bush` (vegetation thickness, cliffs, boulders and fine contours, all measured
 * from LiDAR point clouds, in the colours of an orienteering map).
 */

export type BasemapTheme = 'light' | 'dark';

/** What the ground shows: the full topo, bare relief, or vegetation cover. */
export type BasemapView = 'topo' | 'relief' | 'vegetation' | 'bush';

/** A MapLibre source definition (vector, raster-dem), passed through as is. */
export type BasemapSource = Record<string, unknown>;

export interface BasemapSources {
  base: BasemapSource;
  contour?: BasemapSource;
  canopy?: BasemapSource;
  dem?: BasemapSource;
  vegetation?: BasemapSource;
  /** LiDAR bush map tiles (scripts/lidar): `vegetation`, `cliffs`, `boulders`, `contours`. */
  bush?: BasemapSource;
}

/** Font stacks the glyph server (or the bundled glyphs) can serve. */
export interface BasemapFonts {
  regular: string[];
  bold: string[];
  italic: string[];
}

export interface BasemapStyleOptions {
  theme: BasemapTheme;
  /** Default `topo`. */
  view?: BasemapView;
  sources: BasemapSources;
  /** Glyph URL template with `{fontstack}` and `{range}`. */
  glyphs: string;
  fonts: BasemapFonts;
}

export interface BasemapLayer {
  id: string;
  type: string;
  source?: string;
  'source-layer'?: string;
  minzoom?: number;
  maxzoom?: number;
  filter?: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
}

export interface BasemapStyle {
  version: 8;
  name: string;
  glyphs: string;
  sources: Record<string, BasemapSource>;
  layers: BasemapLayer[];
}

/**
 * Canopy classes: `c` in the canopy archive is the class whose range holds the
 * pixel's tree-canopy cover (%). Below the first class (under 15%) the ground
 * counts as open and is not drawn, so moorland and alpine tops stay open.
 * Shared with scripts/build-canopy.ts, which classifies with these bounds.
 */
export const CANOPY_CLASSES = [
  { c: 1, min: 15, max: 30 },
  { c: 2, min: 30, max: 45 },
  { c: 3, min: 45, max: 60 },
  { c: 4, min: 60, max: 75 },
  { c: 5, min: 75, max: 101 },
] as const;

/**
 * Canopy is drawn from z8. Below that a long trail's corridor of canopy would
 * show as a band across the whole-trail view, so the OSM/landcover forest
 * stands in everywhere instead.
 */
export const CANOPY_MIN_ZOOM = 8;

/** Font stacks for the online glyph server (OpenFreeMap serves these). */
export const ONLINE_FONTS: BasemapFonts = {
  regular: ['Noto Sans Regular'],
  bold: ['Noto Sans Bold'],
  italic: ['Noto Sans Italic'],
};
export const ONLINE_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

/** Mapterhorn terrain (Copernicus GLO-30 and national DEMs), terrarium-encoded 512 px WebP. */
export const MAPTERHORN_DEM: BasemapSource = {
  type: 'raster-dem',
  tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'],
  encoding: 'terrarium',
  tileSize: 512,
  maxzoom: 12,
  attribution: '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>',
};

/**
 * The same terrain at its full detail. Above z12 Mapterhorn serves national
 * LiDAR models where they exist: Australia 5 m (to z14), Tasmania 2 m,
 * New Zealand and much of the US 1 m (to z16). Where there is none it answers
 * 404, and MapLibre scales up the deepest tile it has (30 m Copernicus).
 */
export const LIDAR_DEM: BasemapSource = { ...MAPTERHORN_DEM, maxzoom: 16 };

/**
 * Vegetation thickness in the bush map, `c` in its tiles: how much of the
 * laser was stopped between knee and head height. Orienteering colours:
 * yellow open, white clear forest, darker green slower. Ground the laser could
 * not see through to has no polygon and shows as the plain grey ground.
 */
export const BUSH_CLASSES = [
  { c: 0, label: 'Open ground', light: '#ffdd78', dark: '#b89c4c' },
  { c: 1, label: 'Clear forest', light: '#ffffff', dark: '#bfc4bd' },
  { c: 2, label: 'Some undergrowth', light: '#cdf0be', dark: '#96bb88' },
  { c: 3, label: 'Thick', light: '#82cd6e', dark: '#589a4a' },
  { c: 4, label: 'Very thick', light: '#28963c', dark: '#1c652c' },
] as const;

/**
 * The bush map's bare ground, contours and rock. The night map keeps the printed
 * map's order (pale is clear, dark is thick, rock is black), only dimmed: on a
 * dark ground the greens cannot be told apart, nor black cliffs seen.
 */
export const BUSH_INK = {
  light: { ground: '#dcd8cf', contour: '#a5622d', rock: '#000000' },
  dark: { ground: '#85817b', contour: '#6b431c', rock: '#000000' },
} as const;

interface Palette {
  /** Ground of the `relief` and `vegetation` views: a mid tone, so light and shade both show. */
  reliefGround: string;
  reliefShadow: string;
  reliefHighlight: string;
  /** `raster-brightness-max` of the vegetation raster. */
  vegetationBrightness: number;
  ground: string;
  /** Canopy class 1..5 fills, index 0 = class 1. */
  canopy: [string, string, string, string, string];
  canopyOpacity: number;
  /** OSM wood/forest outside canopy coverage. */
  forestFallback: string;
  scrub: string;
  grass: string;
  rock: string;
  ice: string;
  wetland: string;
  urban: string;
  park: string;
  parkText: string;
  shadow: string;
  highlight: string;
  accent: string;
  shadeExaggeration: number;
  water: string;
  waterLine: string;
  waterText: string;
  contour: string;
  contourLabel: string;
  contourMinorOpacity: number;
  contourIndexOpacity: number;
  cliff: string;
  path: string;
  track: string;
  roadMinor: string;
  roadCasing: string;
  roadMajor: string;
  rail: string;
  building: string;
  boundary: string;
  text: string;
  halo: string;
  peak: string;
}

const PALETTES: Record<BasemapTheme, Palette> = {
  light: {
    reliefGround: '#dcd8cf',
    reliefShadow: '#2b241b',
    reliefHighlight: '#ffffff',
    vegetationBrightness: 1,
    ground: '#f5f2e9',
    canopy: ['#d6e7b6', '#c4dea2', '#acd18d', '#92c378', '#6fa45d'],
    canopyOpacity: 1,
    forestFallback: '#92c378',
    scrub: '#e2e8c4',
    grass: '#eef0d8',
    rock: '#e6e0d6',
    ice: '#f4f8fb',
    wetland: '#d4e6dc',
    urban: '#ebe5dc',
    park: '#5d8a3a',
    parkText: '#2f5219',
    shadow: '#473b2a',
    highlight: '#fffdf3',
    accent: '#5b4a35',
    shadeExaggeration: 0.25,
    water: '#a9d1e6',
    waterLine: '#4f95c9',
    waterText: '#2b6a9a',
    contour: '#94561f',
    contourLabel: '#8a5426',
    contourMinorOpacity: 0.5,
    contourIndexOpacity: 0.78,
    cliff: '#6b5d50',
    path: '#7a3b1a',
    track: '#8a6a4a',
    roadMinor: '#ffffff',
    roadCasing: '#a89c8c',
    roadMajor: '#fbe7a4',
    rail: '#8a847c',
    building: '#cbbfb3',
    boundary: '#8a7a9a',
    text: '#2a2620',
    halo: '#f8f5ee',
    peak: '#4b3622',
  },
  dark: {
    reliefGround: '#3a3e3d',
    reliefShadow: '#000000',
    reliefHighlight: '#a9b4bd',
    vegetationBrightness: 0.6,
    ground: '#171b19',
    canopy: ['#1e2f20', '#1f3421', '#203a21', '#1f4022', '#1d4723'],
    canopyOpacity: 1,
    forestFallback: '#1f4022',
    scrub: '#1f241d',
    grass: '#1c211d',
    rock: '#26241f',
    ice: '#2a3036',
    wetland: '#18282a',
    urban: '#22252a',
    park: '#7fae6a',
    parkText: '#9cc488',
    shadow: '#000000',
    highlight: '#5d6876',
    accent: '#000000',
    shadeExaggeration: 0.3,
    water: '#123047',
    waterLine: '#2f6f9a',
    waterText: '#7fb3d6',
    contour: '#c9a77c',
    contourLabel: '#d8bf9a',
    contourMinorOpacity: 0.26,
    contourIndexOpacity: 0.48,
    cliff: '#9a8c7c',
    path: '#d2b48c',
    track: '#8a7a66',
    roadMinor: '#4a4f4c',
    roadCasing: '#2a2e2c',
    roadMajor: '#6a5f3c',
    rail: '#5a5e5c',
    building: '#3a3d3b',
    boundary: '#8a7a9a',
    text: '#d6dcd8',
    halo: '#171b19',
    peak: '#e0d2bc',
  },
};

/** Layer ids of the contour lines and their labels, for callers that toggle them. */
export const CONTOUR_LAYER_IDS = [
  'contour-10',
  'contour-20',
  'contour-50',
  'contour-100',
  'contour-500',
  'contour-label',
  'contour-label-50',
];
/** `places` kinds no bigger than a farm. */
const MINOR_PLACES = ['locality', 'farm', 'isolated_dwelling'];
/** `pois` kinds a hiker looks for that the basemap marks with a dot. */
const HIKING_POINT_KINDS = [
  'alpine_hut',
  'wilderness_hut',
  'shelter',
  'camp_site',
  'saddle',
  'pass',
  'cave_entrance',
  'spring',
  'hot_spring',
];
/** Layer ids drawn from the canopy source. */
export const CANOPY_LAYER_IDS = ['canopy-mask', 'canopy'];

/**
 * Land-cover fills the `relief` and `vegetation` views leave out: colour that
 * means something else would hide the shading, or read as vegetation.
 */
const LAND_COVER_LAYER_IDS = new Set([
  'forest-fallback-low',
  'forest-fallback',
  'landuse-urban',
  'landuse-grass',
  'landuse-scrub',
  'landuse-rock',
  'landuse-ice',
  'landuse-wetland',
]);

/**
 * Contours the `relief` view also leaves out: they come from 30 m satellite
 * heights and visibly disagree with LiDAR ground. The 100 m lines stay, for scale.
 */
const FINE_CONTOUR_LAYER_IDS = new Set(['contour-10', 'contour-20', 'contour-50']);

const zoomRamp = (...stops: unknown[]): unknown[] => ['interpolate', ['linear'], ['zoom'], ...stops];
const kindIn = (kinds: string[]): unknown[] => ['in', ['get', 'kind'], ['literal', kinds]];
const kindDetailIn = (kinds: string[]): unknown[] => ['in', ['get', 'kind_detail'], ['literal', kinds]];

/**
 * A feature has an English name worth drawing beside its local one. Protomaps
 * sets `script` only on names outside the Latin alphabet (Nepal, Japan), so
 * Māori and Aboriginal names are always drawn as they are.
 */
const HAS_ENGLISH = ['all', ['has', 'script'], ['has', 'name:en']];
/** Name for a label along a line: one line of text, in Latin letters where there is a choice. */
const LINE_NAME = ['case', HAS_ENGLISH, ['get', 'name:en'], ['get', 'name']];
/**
 * Name for a label at a point: the English name over the local one, which is
 * what the signs say. The offline font has no Devanagari or Japanese, so
 * without the English line these labels were blank in a pack.
 */
const POINT_NAME = ['case', HAS_ENGLISH, ['concat', ['get', 'name:en'], '\n', ['get', 'name']], ['get', 'name']];

/**
 * Build the basemap style for one theme. Optional sources that are not given
 * simply leave their layers out, so an offline pack without contours or canopy,
 * or a map with no relief, is still a complete style.
 */
export function buildBasemapStyle(opts: BasemapStyleOptions): BasemapStyle {
  const P = PALETTES[opts.theme];
  const F = opts.fonts;
  const view = opts.view ?? 'topo';
  const topo = view === 'topo';
  const { base, contour, dem } = opts.sources;
  const canopy = topo ? opts.sources.canopy : undefined;
  const bush = view === 'bush' ? opts.sources.bush : undefined;
  const vegetation = view === 'vegetation' ? opts.sources.vegetation : undefined;
  const sources: Record<string, BasemapSource> = { base };
  if (contour) sources.contour = contour;
  if (canopy) sources.canopy = canopy;
  if (dem) sources.dem = dem;
  if (vegetation) sources.vegetation = vegetation;
  if (bush) sources.bush = bush;

  const layers: BasemapLayer[] = [
    {
      id: 'background',
      type: 'background',
      paint: { 'background-color': topo ? P.ground : bush ? BUSH_INK[opts.theme].ground : P.reliefGround },
    },
    // Forest from OSM, for wherever the canopy source does not reach (and the
    // whole map when there is none). Low zooms have only Protomaps' landcover.
    {
      id: 'forest-fallback-low',
      type: 'fill',
      source: 'base',
      'source-layer': 'landcover',
      maxzoom: 8,
      filter: ['==', ['get', 'kind'], 'forest'],
      paint: { 'fill-color': P.forestFallback, 'fill-opacity': 0.7 },
    },
    {
      id: 'landcover-bare-low',
      type: 'fill',
      source: 'base',
      'source-layer': 'landcover',
      maxzoom: 8,
      filter: kindIn(['barren', 'glacier']),
      paint: { 'fill-color': ['match', ['get', 'kind'], 'glacier', P.ice, P.rock], 'fill-opacity': 0.7 },
    },
    {
      id: 'forest-fallback',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['wood', 'forest']),
      paint: { 'fill-color': P.forestFallback, 'fill-opacity': 0.85 },
    },
  ];

  // Inside the canopy archive's coverage, paint the ground back over the OSM
  // forest: there the canopy classes are the only forest drawn.
  if (canopy)
    layers.push({
      id: 'canopy-mask',
      minzoom: CANOPY_MIN_ZOOM,
      type: 'fill',
      source: 'canopy',
      'source-layer': 'coverage',
      paint: { 'fill-color': P.ground, 'fill-antialias': false },
    });

  layers.push(
    {
      id: 'landuse-urban',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['residential', 'commercial', 'industrial', 'retail', 'railway', 'military']),
      paint: { 'fill-color': P.urban, 'fill-opacity': 0.8 },
    },
    {
      id: 'landuse-grass',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['farmland', 'meadow', 'grassland', 'grass', 'park', 'recreation_ground', 'golf_course', 'pitch']),
      paint: { 'fill-color': P.grass },
    },
    {
      id: 'landuse-scrub',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['scrub', 'heath']),
      paint: { 'fill-color': P.scrub },
    }
  );

  if (canopy)
    layers.push({
      id: 'canopy',
      minzoom: CANOPY_MIN_ZOOM,
      type: 'fill',
      source: 'canopy',
      'source-layer': 'canopy',
      paint: {
        'fill-color': [
          'match',
          ['get', 'c'],
          1,
          P.canopy[0],
          2,
          P.canopy[1],
          3,
          P.canopy[2],
          4,
          P.canopy[3],
          P.canopy[4],
        ],
        'fill-opacity': P.canopyOpacity,
        'fill-antialias': false,
      },
    });

  layers.push(
    {
      id: 'landuse-rock',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['bare_rock', 'scree', 'sand', 'beach', 'quarry']),
      paint: { 'fill-color': P.rock },
    },
    {
      id: 'landuse-ice',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['glacier']),
      paint: { 'fill-color': P.ice },
    },
    {
      id: 'landuse-wetland',
      type: 'fill',
      source: 'base',
      'source-layer': 'landuse',
      filter: kindIn(['wetland', 'marsh', 'swamp', 'bog']),
      paint: { 'fill-color': P.wetland, 'fill-opacity': 0.7 },
    }
  );

  if (vegetation)
    layers.push({
      id: 'vegetation',
      type: 'raster',
      source: 'vegetation',
      paint: { 'raster-brightness-max': P.vegetationBrightness },
    });

  if (bush)
    layers.push({
      id: 'bush-vegetation',
      type: 'fill',
      source: 'bush',
      'source-layer': 'vegetation',
      paint: {
        'fill-color': [
          'match',
          ['get', 'c'],
          ...BUSH_CLASSES.slice(0, -1).flatMap(k => [k.c, k[opts.theme]]),
          BUSH_CLASSES[BUSH_CLASSES.length - 1][opts.theme],
        ],
        'fill-antialias': false,
      },
    });

  if (dem && !topo) {
    // Lit from four sides, so a gully or cliff line shows whichever way it runs.
    layers.push({
      id: 'hillshade',
      type: 'hillshade',
      source: 'dem',
      paint: {
        'hillshade-method': 'multidirectional',
        'hillshade-illumination-direction': [225, 270, 315, 360],
        'hillshade-illumination-altitude': [35, 35, 35, 35],
        'hillshade-shadow-color': Array(4).fill(P.reliefShadow),
        'hillshade-highlight-color': Array(4).fill(P.reliefHighlight),
        'hillshade-exaggeration': view === 'relief' ? 0.85 : view === 'bush' ? 0.25 : 0.15,
      },
    });
  } else if (dem) {
    layers.push({
      id: 'hillshade',
      type: 'hillshade',
      source: 'dem',
      paint: {
        'hillshade-shadow-color': P.shadow,
        'hillshade-highlight-color': P.highlight,
        'hillshade-accent-color': P.accent,
        'hillshade-exaggeration': P.shadeExaggeration,
        'hillshade-illumination-direction': 315,
      },
    });
  }

  layers.push(
    {
      id: 'park-outline',
      type: 'line',
      source: 'base',
      'source-layer': 'landuse',
      minzoom: 8,
      filter: kindIn(['national_park', 'nature_reserve', 'protected_area']),
      paint: {
        'line-color': P.park,
        'line-width': zoomRamp(8, 1.5, 13, 4),
        'line-opacity': 0.35,
        'line-offset': zoomRamp(8, 0.75, 13, 2),
      },
    },
    {
      id: 'water',
      type: 'fill',
      source: 'base',
      'source-layer': 'water',
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'fill-color': P.water },
    },
    {
      id: 'water-edge',
      type: 'line',
      source: 'base',
      'source-layer': 'water',
      minzoom: 12,
      filter: ['==', ['geometry-type'], 'Polygon'],
      paint: { 'line-color': P.waterLine, 'line-width': 0.6, 'line-opacity': 0.6 },
    },
    {
      id: 'waterway-stream',
      type: 'line',
      source: 'base',
      'source-layer': 'water',
      minzoom: 11,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], kindIn(['stream', 'ditch', 'drain'])],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': P.waterLine,
        'line-width': zoomRamp(11, 0.4, 14, 1, 16, 1.8),
        'line-opacity': zoomRamp(11, 0.5, 13, 0.9),
      },
    },
    {
      id: 'waterway-river',
      type: 'line',
      source: 'base',
      'source-layer': 'water',
      filter: ['all', ['==', ['geometry-type'], 'LineString'], kindIn(['river', 'canal'])],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.waterLine, 'line-width': zoomRamp(8, 0.8, 12, 1.8, 16, 4) },
    }
  );

  if (contour && !bush) layers.push(...contourLines(P));
  if (bush) layers.push(...bushLines(opts.theme));

  layers.push(
    {
      id: 'cliff',
      type: 'line',
      source: 'base',
      'source-layer': 'earth',
      minzoom: 12,
      filter: ['==', ['get', 'kind'], 'cliff'],
      paint: { 'line-color': P.cliff, 'line-width': zoomRamp(12, 0.8, 16, 1.6), 'line-opacity': 0.8 },
    },
    {
      id: 'ferry',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 11,
      filter: ['==', ['get', 'kind'], 'ferry'],
      paint: { 'line-color': P.waterText, 'line-width': zoomRamp(11, 0.8, 16, 1.6), 'line-dasharray': [4, 3] },
    },
    {
      id: 'boundary',
      type: 'line',
      source: 'base',
      'source-layer': 'boundaries',
      filter: ['<=', ['to-number', ['get', 'kind_detail'], 10], 4],
      paint: {
        'line-color': P.boundary,
        'line-width': zoomRamp(3, 0.6, 10, 1.4),
        'line-dasharray': [4, 2],
        'line-opacity': 0.6,
      },
    },
    {
      id: 'road-path-casing',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 12,
      filter: ['all', ['==', ['get', 'kind'], 'path'], ['!=', ['get', 'kind_detail'], 'track']],
      paint: { 'line-color': P.halo, 'line-width': zoomRamp(12, 1.6, 16, 4), 'line-opacity': 0.5 },
    },
    {
      id: 'road-path',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 11,
      filter: ['all', ['==', ['get', 'kind'], 'path'], ['!=', ['get', 'kind_detail'], 'track']],
      paint: { 'line-color': P.path, 'line-width': zoomRamp(11, 0.6, 14, 1.2, 16, 2), 'line-dasharray': [3, 2] },
    },
    {
      id: 'road-track',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 11,
      filter: ['all', ['==', ['get', 'kind'], 'path'], ['==', ['get', 'kind_detail'], 'track']],
      paint: { 'line-color': P.track, 'line-width': zoomRamp(11, 0.6, 16, 2.4), 'line-dasharray': [5, 2] },
    },
    {
      id: 'road-minor-casing',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 10,
      filter: ['==', ['get', 'kind'], 'minor_road'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.roadCasing, 'line-width': zoomRamp(10, 1, 13, 2.6, 16, 7) },
    },
    {
      id: 'road-minor',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 10,
      filter: ['==', ['get', 'kind'], 'minor_road'],
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.roadMinor, 'line-width': zoomRamp(10, 0.6, 13, 1.6, 16, 5) },
    },
    {
      id: 'road-major-casing',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      filter: kindIn(['major_road', 'highway']),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.roadCasing, 'line-width': zoomRamp(6, 0.8, 10, 1.6, 13, 4, 16, 10) },
    },
    {
      id: 'road-major',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      filter: kindIn(['major_road', 'highway']),
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': P.roadMajor, 'line-width': zoomRamp(6, 0.5, 10, 1.1, 13, 2.8, 16, 8) },
    },
    {
      id: 'rail',
      type: 'line',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 9,
      filter: ['all', ['==', ['get', 'kind'], 'rail'], ['==', ['get', 'kind_detail'], 'rail']],
      paint: { 'line-color': P.rail, 'line-width': zoomRamp(9, 0.6, 16, 2), 'line-dasharray': [6, 3] },
    },
    {
      id: 'building',
      type: 'fill',
      source: 'base',
      'source-layer': 'buildings',
      minzoom: 13,
      paint: { 'fill-color': P.building },
    }
  );

  if (contour && !bush) {
    layers.push({
      id: 'contour-label',
      type: 'symbol',
      source: 'contour',
      'source-layer': 'contour',
      minzoom: 12,
      filter: [
        'all',
        ['==', ['%', ['to-number', ['get', 'elevation']], 100], 0],
        ['>', ['to-number', ['get', 'elevation']], 0],
      ],
      layout: {
        'symbol-placement': 'line',
        'text-field': ['to-string', ['to-number', ['get', 'elevation']]],
        'text-font': F.regular,
        'text-size': zoomRamp(12, 9, 16, 11),
        'text-max-angle': 25,
        'text-padding': 120,
        'symbol-spacing': 400,
      },
      paint: { 'text-color': P.contourLabel, 'text-halo-color': P.halo, 'text-halo-width': 1.6 },
    });
  }

  // The 50 m lines between are labelled too once there is room for it.
  const label100 = layers.find(l => l.id === 'contour-label');
  if (label100)
    layers.splice(layers.indexOf(label100), 0, {
      ...label100,
      id: 'contour-label-50',
      minzoom: 15,
      filter: [
        'all',
        ['==', ['%', ['to-number', ['get', 'elevation']], 100], 50],
        ['>', ['to-number', ['get', 'elevation']], 0],
      ],
    });

  const waterLabelLayout = {
    'text-field': POINT_NAME,
    'text-font': F.italic,
    'text-size': zoomRamp(9, 10, 15, 13),
    'text-max-width': 7,
    'text-padding': 6,
    'symbol-sort-key': ['to-number', ['get', 'min_zoom'], 20],
  };
  const waterLabelPaint = { 'text-color': P.waterText, 'text-halo-color': P.halo, 'text-halo-width': 1.2 };
  layers.push(
    {
      // The other half of the lake names: the tiles hold a small lake's name in
      // `pois` until its point in `water` starts. One held in both is drawn once,
      // since its two labels collide.
      id: 'lake-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 11,
      filter: ['all', ['==', ['get', 'kind'], 'water'], ['has', 'name']],
      layout: waterLabelLayout,
      paint: waterLabelPaint,
    },
    {
      id: 'water-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'water',
      // Names are on point features: the water polygons never carry one.
      minzoom: 7,
      filter: [
        'all',
        ['==', ['geometry-type'], 'Point'],
        ['has', 'name'],
        kindIn(['water', 'lake', 'bay', 'strait', 'sea', 'ocean']),
      ],
      layout: waterLabelLayout,
      paint: waterLabelPaint,
    },
    {
      id: 'waterway-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'water',
      minzoom: 13,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], ['has', 'name']],
      layout: {
        'symbol-placement': 'line',
        'text-field': LINE_NAME,
        'text-font': F.italic,
        'text-size': 10,
        'symbol-spacing': 350,
      },
      paint: { 'text-color': P.waterText, 'text-halo-color': P.halo, 'text-halo-width': 1.2 },
    },
    {
      // Track names, as on the signs, giving way to road names. The tiles name a
      // path only from z14.
      id: 'path-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 14,
      filter: ['all', ['==', ['get', 'kind'], 'path'], ['has', 'name']],
      layout: {
        'symbol-placement': 'line',
        'text-field': LINE_NAME,
        'text-font': F.regular,
        'text-size': zoomRamp(14, 9.5, 16, 11),
        'text-offset': [0, 0.9],
        'text-max-angle': 30,
        'text-padding': 20,
        'symbol-spacing': 450,
      },
      paint: { 'text-color': P.path, 'text-halo-color': P.halo, 'text-halo-width': 1.4 },
    },
    {
      id: 'road-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'roads',
      minzoom: 13,
      filter: ['all', kindIn(['major_road', 'minor_road', 'highway']), ['has', 'name']],
      layout: {
        'symbol-placement': 'line',
        'text-field': LINE_NAME,
        'text-font': F.regular,
        'text-size': 10,
        'symbol-spacing': 300,
      },
      paint: { 'text-color': P.text, 'text-halo-color': P.halo, 'text-halo-width': 1.4 },
    },
    {
      // Unnamed tops with a surveyed height: something to check an altimeter against.
      id: 'spot-height',
      type: 'symbol',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 14,
      filter: ['all', ['==', ['get', 'kind'], 'peak'], ['!', ['has', 'name']], ['has', 'elevation']],
      layout: {
        'text-field': ['concat', '· ', ['to-string', ['round', ['to-number', ['get', 'elevation'], 0]]]],
        'text-font': F.regular,
        'text-size': 10,
      },
      paint: { 'text-color': P.peak, 'text-halo-color': P.halo, 'text-halo-width': 1.3 },
    },
    {
      id: 'park-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 7,
      maxzoom: 12,
      filter: [
        'all',
        ['has', 'name'],
        // Reserves are many and small: hold them back until there is room.
        [
          'step',
          ['zoom'],
          ['==', ['get', 'kind'], 'national_park'],
          10,
          kindIn(['national_park', 'nature_reserve', 'protected_area']),
        ],
      ],
      layout: {
        'text-field': POINT_NAME,
        'text-font': F.italic,
        'text-size': ['match', ['get', 'kind'], 'national_park', 13, 11],
        'text-max-width': 8,
        'text-padding': 24,
        'symbol-sort-key': ['to-number', ['get', 'min_zoom'], 20],
      },
      paint: { 'text-color': P.parkText, 'text-halo-color': P.halo, 'text-halo-width': 1.8 },
    },
    {
      id: 'landform-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 11,
      filter: ['all', kindIn(['glacier', 'valley', 'mountain_range']), ['has', 'name']],
      layout: {
        'text-field': POINT_NAME,
        'text-font': F.italic,
        'text-size': 11,
        'text-max-width': 8,
        'text-padding': 12,
        'symbol-sort-key': ['to-number', ['get', 'min_zoom'], 20],
      },
      paint: {
        'text-color': ['match', ['get', 'kind'], 'glacier', P.waterText, P.peak],
        'text-halo-color': P.halo,
        'text-halo-width': 1.4,
      },
    },
    {
      // Kept small and quiet: the trail's own huts and water are drawn over the
      // basemap, larger. The tiles hold these only at z15.
      id: 'hiking-point',
      type: 'circle',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 15,
      filter: kindIn(HIKING_POINT_KINDS),
      paint: {
        'circle-color': ['match', ['get', 'kind'], ['spring', 'hot_spring'], P.waterText, P.peak],
        'circle-radius': 2.6,
        'circle-stroke-color': P.halo,
        'circle-stroke-width': 1.2,
      },
    },
    {
      id: 'hiking-point-label',
      type: 'symbol',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 15,
      filter: ['all', kindIn(HIKING_POINT_KINDS), ['has', 'name']],
      layout: {
        'text-field': POINT_NAME,
        'text-font': F.regular,
        'text-size': 10.5,
        'text-anchor': 'top',
        'text-offset': [0, 0.5],
        'text-max-width': 8,
      },
      paint: {
        'text-color': ['match', ['get', 'kind'], ['spring', 'hot_spring'], P.waterText, P.peak],
        'text-halo-color': P.halo,
        'text-halo-width': 1.4,
      },
    },
    {
      id: 'peak',
      type: 'symbol',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 10,
      filter: ['all', ['==', ['get', 'kind'], 'peak'], ['has', 'name']],
      layout: {
        'text-field': [
          'case',
          ['has', 'elevation'],
          [
            'format',
            POINT_NAME,
            {},
            '\n',
            {},
            ['concat', ['to-string', ['round', ['to-number', ['get', 'elevation'], 0]]], ' m'],
            { 'font-scale': 0.85 },
          ],
          POINT_NAME,
        ],
        'text-font': F.bold,
        'text-size': zoomRamp(10, 10, 15, 12.5),
        'text-anchor': 'top',
        'text-offset': [0, 0.4],
        'text-max-width': 8,
        'symbol-sort-key': ['-', 0, ['to-number', ['get', 'elevation'], 0]],
      },
      paint: { 'text-color': P.peak, 'text-halo-color': P.halo, 'text-halo-width': 1.5 },
    },
    {
      // A dot rather than a ▲ glyph: the offline packs' bundled font has no
      // geometric shapes, and circles never block the peak's name below them.
      id: 'peak-marker',
      type: 'circle',
      source: 'base',
      'source-layer': 'pois',
      minzoom: 10,
      filter: ['all', ['==', ['get', 'kind'], 'peak'], ['has', 'name']],
      paint: {
        'circle-color': P.peak,
        'circle-radius': zoomRamp(10, 1.8, 15, 2.8),
        'circle-stroke-color': P.halo,
        'circle-stroke-width': 1,
      },
    },
    {
      // Farms, single dwellings and named spots with nobody living there: useful
      // on the ground, but as many as the villages, so smaller and later.
      id: 'place-minor',
      type: 'symbol',
      source: 'base',
      'source-layer': 'places',
      minzoom: 13,
      filter: [
        'all',
        ['==', ['get', 'kind'], 'locality'],
        ['step', ['zoom'], ['==', ['get', 'kind_detail'], 'locality'], 14, kindDetailIn(MINOR_PLACES)],
      ],
      layout: {
        'text-field': POINT_NAME,
        'text-font': F.regular,
        'text-size': 10.5,
        'text-max-width': 8,
      },
      paint: { 'text-color': P.text, 'text-halo-color': P.halo, 'text-halo-width': 1.5, 'text-opacity': 0.85 },
    },
    {
      id: 'place',
      type: 'symbol',
      source: 'base',
      'source-layer': 'places',
      filter: ['all', ['==', ['get', 'kind'], 'locality'], ['!', kindDetailIn(MINOR_PLACES)]],
      layout: {
        'text-field': POINT_NAME,
        'text-font': F.bold,
        'text-size': ['match', ['get', 'kind_detail'], ['city', 'town'], 14, 'hamlet', 11, 12],
        'symbol-sort-key': ['to-number', ['get', 'min_zoom'], 20],
      },
      paint: { 'text-color': P.text, 'text-halo-color': P.halo, 'text-halo-width': 2 },
    }
  );

  return {
    version: 8,
    name: `Tracknotes ${topo ? '' : `${view} `}${opts.theme === 'dark' ? 'night' : topo ? 'canopy topo' : 'day'}`,
    glyphs: opts.glyphs,
    sources,
    layers: topo
      ? layers
      : layers.filter(l => !LAND_COVER_LAYER_IDS.has(l.id) && !(view === 'relief' && FINE_CONTOUR_LAYER_IDS.has(l.id))),
  };
}

/**
 * Contour lines. The interval steps with zoom so lines stay a few pixels apart
 * in steep country: 100 m (500 m bolder) from z9, 50 m for z11–13, 20 m from
 * z13, 10 m fading in from z14. Each layer's minzoom is at or after the zoom its data
 * tier starts (`CONTOUR_TIERS`), never before, or it would draw nothing there.
 * `elevation > 0` everywhere: 0 m is the coastline and below it bathymetry.
 */
function contourLines(P: Palette): BasemapLayer[] {
  const elev = ['to-number', ['get', 'elevation']];
  const line = (
    id: string,
    filter: unknown[],
    minzoom: number,
    maxzoom: number | undefined,
    width: unknown,
    opacity: unknown
  ): BasemapLayer => ({
    id,
    type: 'line',
    source: 'contour',
    'source-layer': 'contour',
    minzoom,
    ...(maxzoom === undefined ? {} : { maxzoom }),
    filter: ['all', filter, ['>', elev, 0]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': P.contour, 'line-width': width, 'line-opacity': opacity },
  });
  const minor = P.contourMinorOpacity;
  const index = P.contourIndexOpacity;
  return [
    line(
      'contour-10',
      ['all', ['==', ['%', elev, 10], 0], ['!=', ['%', elev, 20], 0]],
      14,
      undefined,
      zoomRamp(14, 0.4, 16, 0.7),
      zoomRamp(14, minor * 0.45, 15, minor * 0.8)
    ),
    line(
      'contour-20',
      ['all', ['==', ['%', elev, 20], 0], ['!=', ['%', elev, 100], 0]],
      13,
      undefined,
      zoomRamp(13, 0.45, 14, 0.6, 16, 0.9),
      minor
    ),
    line(
      'contour-50',
      ['all', ['==', ['%', elev, 50], 0], ['!=', ['%', elev, 100], 0]],
      11,
      13,
      zoomRamp(11, 0.35, 13, 0.6),
      minor
    ),
    line(
      'contour-100',
      ['all', ['==', ['%', elev, 100], 0], ['!=', ['%', elev, 500], 0]],
      9,
      undefined,
      zoomRamp(9, 0.35, 12, 0.9, 16, 1.4),
      zoomRamp(9, index * 0.3, 10, index * 0.5, 12, index)
    ),
    line(
      'contour-500',
      ['==', ['%', elev, 500], 0],
      9,
      undefined,
      zoomRamp(9, 0.7, 12, 1.4, 16, 2),
      zoomRamp(9, index * 0.8, 12, index)
    ),
  ];
}

/** The bush map's contours, cliffs (black) and possible boulders. */
function bushLines(theme: BasemapTheme): BasemapLayer[] {
  const { rock, contour } = BUSH_INK[theme];
  const index = ['==', ['%', ['get', 'elevation'], 25], 0];
  return [
    {
      id: 'bush-contour',
      type: 'line',
      source: 'bush',
      'source-layer': 'contours',
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': contour,
        'line-width': zoomRamp(13, ['case', index, 0.7, 0.25], 16, ['case', index, 1.6, 0.8]),
        'line-opacity': ['case', index, 0.9, 0.7],
      },
    },
    // The steep ground itself, outlined so a thin face still shows zoomed out.
    {
      id: 'bush-cliff',
      type: 'fill',
      source: 'bush',
      'source-layer': 'cliffs',
      paint: { 'fill-color': rock },
    },
    {
      id: 'bush-cliff-edge',
      type: 'line',
      source: 'bush',
      'source-layer': 'cliffs',
      layout: { 'line-join': 'round' },
      paint: { 'line-color': rock, 'line-width': zoomRamp(13, 0.5, 16, 1.2) },
    },
    {
      id: 'bush-boulder',
      type: 'circle',
      source: 'bush',
      'source-layer': 'boulders',
      minzoom: 13,
      paint: {
        'circle-color': rock,
        'circle-radius': zoomRamp(13, 0.8, 16, ['interpolate', ['linear'], ['get', 'h'], 1, 2, 5, 4.5]),
      },
    },
  ];
}

/** Attribution for the sources a style draws (HTML, for the map's credit control). */
export function basemapAttribution(sources: BasemapSources): string[] {
  const out = [
    '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    '<a href="https://protomaps.com">Protomaps</a>',
  ];
  if (sources.contour)
    out.push(
      'Contours: Copernicus GLO-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018, provided under COPERNICUS by the European Union and ESA; near New Zealand trails, LiDAR elevation sourced from the LINZ Data Service, CC BY 4.0'
    );
  if (sources.canopy) out.push('Tree canopy: Hansen/UMD/Google/USGS/NASA Global Forest Change (CC BY 4.0)');
  if (sources.dem) out.push('Relief: <a href="https://mapterhorn.com/attribution">© Mapterhorn</a>');
  if (sources.bush?.attribution) out.push(String(sources.bush.attribution));
  if (sources.vegetation)
    out.push(
      'Vegetation: <a href="https://www.dea.ga.gov.au/">Digital Earth Australia</a> © Commonwealth of Australia (Geoscience Australia), CC BY 4.0'
    );
  return out;
}
