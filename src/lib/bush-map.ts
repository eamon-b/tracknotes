/**
 * The LiDAR bush map: vegetation thickness, cliffs, possible boulders and 5 m
 * contours measured from raw point clouds by `scripts/lidar/`, one area at a
 * time. `BUSH_AREAS` lists the areas built, each a directory of vector tiles
 * under `BUSH_TILES_URL`, which the site and the app both read.
 *
 * Pure and platform-neutral.
 */

import type { BasemapSource } from './basemap-style';

export interface BushArea {
  id: string;
  /** Hash of its tiles, printed by `npm run upload:bush`: they are at `<id>/<rev>/`. */
  rev: string;
  /** Bundled trails that cross the area; their maps offer the bush map. */
  trails: readonly string[];
  /** west, south, east, north */
  bounds: readonly [number, number, number, number];
  /** Year the LiDAR was flown, or the span of years: vegetation is as thick as it was then. */
  surveyed: string;
  /** Whether its tiles show possible boulders: left out where they turned out to be trees. */
  boulders: boolean;
  /** Credit for the point cloud. */
  credit: { text: string; url: string; licence: string; licenceUrl: string };
}

/** Zooms `build-bush-area.sh` cuts every area to; deeper zooms scale up the last. */
export const BUSH_MIN_ZOOM = 12;
export const BUSH_MAX_ZOOM = 16;

/** Said in place of a blank map while a whole trail is in view. */
export const BUSH_ZOOM_HINT = 'Zoom in to see the bush map';

/** Whether the bush map draws anything at a MapLibre zoom (Leaflet's is one more). */
export function bushShowsAt(zoom: number): boolean {
  return zoom >= BUSH_MIN_ZOOM;
}

/** The tiles' public home, in the R2 bucket (`scripts/upload-bush.sh`). */
export const BUSH_TILES_URL = 'https://data.tracknotes.info/bush';

export const BUSH_AREAS: readonly BushArea[] = [
  {
    id: 'abel-tasman-torrent-bay',
    rev: '2ccc5742ad9e',
    trails: ['abel_tasman'],
    bounds: [173.045591, -40.920384, 173.057005, -40.900921],
    surveyed: '2023',
    boulders: true,
    credit: {
      text: 'LiDAR: Tasman District Council and Toitū Te Whenua LINZ',
      url: 'https://doi.org/10.5069/G94M92SX',
      licence: 'CC BY 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    },
  },
  {
    // The track's first 2.3 km, down Nellies Glen: the dense survey stops there.
    id: 'six-foot-nellies-glen',
    rev: '652298eb5303',
    trails: ['six_foot_track'],
    bounds: [150.274125, -33.721818, 150.295176, -33.697944],
    surveyed: '2019',
    boulders: false,
    credit: {
      // The licence asks for this wording and the date the data was extracted.
      text: 'LiDAR: © Department of Customer Service (NSW Spatial Services), extracted 2 January 2027',
      url: 'https://elevation.fsdf.org.au/',
      licence: 'CC BY 3.0 AU',
      licenceUrl: 'https://creativecommons.org/licenses/by/3.0/au/',
    },
  },
  {
    // 500 m either side; the southern 5 tiles were flown in 2021.
    id: 'royal-coast-track',
    rev: 'd429a09f9002',
    trails: ['royal_coast_track'],
    bounds: [151.005342, -34.215848, 151.167081, -34.087108],
    surveyed: '2020',
    boulders: false,
    credit: {
      text: 'LiDAR: © Department of Customer Service (NSW Spatial Services), extracted 2 January 2027',
      url: 'https://elevation.fsdf.org.au/',
      licence: 'CC BY 3.0 AU and 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/3.0/au/',
    },
  },
  {
    // 500 m either side, with Cape Pillar and Cape Hauy. A 1 km square on the way to Cape Pillar was not among the files.
    id: 'three-capes',
    rev: 'db4ace058d69',
    trails: ['three_capes'],
    bounds: [147.888102, -43.22765, 148.00825, -43.13389],
    surveyed: '2011',
    boulders: false,
    credit: {
      text: 'LiDAR: © State of Tasmania, extracted 2 January 2027',
      url: 'https://elevation.fsdf.org.au/',
      // ELVIS names no version.
      licence: 'CC BY',
      licenceUrl: 'https://creativecommons.org/share-your-work/cclicenses/',
    },
  },
  {
    // 500 m either side. Sydney to Somersby (km 110) was flown in 2020 at 9 to 15 points a square metre;
    // the rest mostly in 2014 at 2 to 3, and a few tiles in 2011.
    id: 'great-north-walk',
    rev: 'fe6f6fc03b16',
    trails: ['great_north_walk'],
    bounds: [151.052178, -33.866638, 151.788597, -32.923358],
    surveyed: '2011–2020',
    boulders: false,
    credit: {
      text: 'LiDAR: © Department of Customer Service (NSW Spatial Services), extracted 2 January 2027',
      url: 'https://elevation.fsdf.org.au/',
      licence: 'CC BY 3.0 AU and 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/3.0/au/',
    },
  },
  {
    // 500 m either side where there is dense LiDAR: Tantangara (NSW, 2025) for most of km 591 to 638, then the ACT (2020)
    // to the end. Blank around km 616 to 620 and 625 to 631, and before km 591.
    id: 'aawt',
    rev: '5fad71bc0957',
    trails: ['aawt'],
    bounds: [148.545717, -35.809892, 149.07105, -35.526731],
    surveyed: '2020–2025',
    boulders: false,
    credit: {
      text: 'LiDAR: © Department of Customer Service (NSW Spatial Services) and © Australian Capital Territory and Aerometrex Limited, extracted 2 January 2027',
      url: 'https://elevation.fsdf.org.au/',
      // The ACT's is 4.0; ELVIS names no version for Tantangara.
      licence: 'CC BY',
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
    },
  },
  {
    // 500 m either side where there is dense LiDAR: km 0 to 83, 154 to 172, 186 to 196, 225 to 228, 235 to 261 and
    // 320 to 360. Near Cudlee Creek (km 243) it was flown soon after the December 2019 fire.
    id: 'heysen',
    rev: '8900a459bd4b',
    trails: ['heysen'],
    bounds: [138.092173, -35.661268, 138.989426, -34.316337],
    surveyed: '2020–2026',
    boulders: false,
    credit: {
      text: 'LiDAR: © Government of South Australia, extracted 2 January 2027',
      url: 'https://elevation.fsdf.org.au/',
      // ELVIS names no version.
      licence: 'CC BY',
      licenceUrl: 'https://creativecommons.org/share-your-work/cclicenses/',
    },
  },
];

/** The area on a trail, if one has been built. */
export function bushAreaFor(
  trailId: string | undefined,
  areas: readonly BushArea[] = BUSH_AREAS
): BushArea | undefined {
  return trailId === undefined ? undefined : areas.find(a => a.trails.includes(trailId));
}

/** The MapLibre source for an area. */
export function bushSource(area: BushArea): BasemapSource {
  const { text, url, licence, licenceUrl } = area.credit;
  return {
    type: 'vector',
    tiles: [`${BUSH_TILES_URL}/${area.id}/${area.rev}/{z}/{x}/{y}.pbf`],
    bounds: [...area.bounds],
    minzoom: BUSH_MIN_ZOOM,
    maxzoom: BUSH_MAX_ZOOM,
    attribution: `<a href="${url}">${text}</a>, <a href="${licenceUrl}">${licence}</a>`,
  };
}
