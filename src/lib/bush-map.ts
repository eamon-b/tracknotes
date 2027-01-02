/**
 * The LiDAR bush map: vegetation thickness, cliffs, possible boulders and 5 m
 * contours measured from raw point clouds by `scripts/lidar/`, one area at a
 * time. `BUSH_AREAS` lists the areas built, each a directory of vector tiles
 * under `public/data/bush/` on the website, which the app reads too.
 *
 * Pure and platform-neutral.
 */

import type { BasemapSource } from './basemap-style';

export interface BushArea {
  /** Directory of its tiles under `data/bush/`. */
  id: string;
  /** Bundled trails that cross the area; their maps offer the bush map. */
  trails: readonly string[];
  /** west, south, east, north */
  bounds: readonly [number, number, number, number];
  /** Year the LiDAR was flown: vegetation is as thick as it was then. */
  surveyed: number;
  /** Whether its tiles show possible boulders: left out where they turned out to be trees. */
  boulders: boolean;
  /** Credit for the point cloud. */
  credit: { text: string; url: string; licence: string; licenceUrl: string };
}

/** Zooms `build-bush-area.sh` cuts every area to; deeper zooms scale up the last. */
export const BUSH_MIN_ZOOM = 12;
export const BUSH_MAX_ZOOM = 16;

export const BUSH_AREAS: readonly BushArea[] = [
  {
    id: 'abel-tasman-torrent-bay',
    trails: ['abel_tasman'],
    bounds: [173.045591, -40.920384, 173.057005, -40.900921],
    surveyed: 2023,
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
    trails: ['six_foot_track'],
    bounds: [150.274125, -33.721818, 150.295176, -33.697944],
    surveyed: 2019,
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
    trails: ['royal_coast_track'],
    bounds: [151.005342, -34.215848, 151.167081, -34.087108],
    surveyed: 2020,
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
    trails: ['three_capes'],
    bounds: [147.888102, -43.22765, 148.00825, -43.13389],
    surveyed: 2011,
    boulders: false,
    credit: {
      text: 'LiDAR: © State of Tasmania, extracted 2 January 2027',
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

/** The MapLibre source for an area; `base` is the absolute URL of the `data/bush` directory. */
export function bushSource(area: BushArea, base: string): BasemapSource {
  const { text, url, licence, licenceUrl } = area.credit;
  return {
    type: 'vector',
    tiles: [`${base.replace(/\/+$/, '')}/${area.id}/{z}/{x}/{y}.pbf`],
    bounds: [...area.bounds],
    minzoom: BUSH_MIN_ZOOM,
    maxzoom: BUSH_MAX_ZOOM,
    attribution: `<a href="${url}">${text}</a>, <a href="${licenceUrl}">${licence}</a>`,
  };
}
