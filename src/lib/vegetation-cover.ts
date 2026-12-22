/**
 * Recent vegetation cover in Australia: Digital Earth Australia's Fractional
 * Cover Percentiles (Geoscience Australia, CC BY 4.0), one 30 m Landsat grid
 * per calendar year, drawn live from DEA's web map service.
 *
 * The layer is the 10th percentile of green cover: how much of each pixel
 * stays green at the browner end of the year. Trees, scrub and heath stay
 * green; grass that browns off does not. It is a view from above, so it says
 * nothing about how thick the scrub is under a closed canopy.
 *
 * Pure and platform-neutral: no DOM, no storage.
 */

interface LatLon {
  lat: number;
  lon: number;
}

/** Mainland Australia and Tasmania: what the dataset covers. */
export const AU_BOUNDS = { minLat: -44, maxLat: -10, minLon: 112, maxLon: 154 } as const;

/**
 * Whether a trail is in Australia: a curated trail says so in
 * `config.country`; an import (no `country`) is when any displayed point falls
 * inside `AU_BOUNDS`.
 */
export function isAustralianTrail(trail: {
  config: object;
  track: { points: readonly LatLon[]; displayPoints?: readonly LatLon[] };
}): boolean {
  const { country } = trail.config as { country?: unknown };
  if (typeof country === 'string' && country) return country === 'AU';
  const points = trail.track.displayPoints ?? trail.track.points;
  return points.some(
    p =>
      p.lat >= AU_BOUNDS.minLat && p.lat <= AU_BOUNDS.maxLat && p.lon >= AU_BOUNDS.minLon && p.lon <= AU_BOUNDS.maxLon
  );
}

/**
 * The WMS request as a MapLibre tile URL. No `time`: the service then answers
 * with the latest year, so the map moves on by itself when a year is added.
 */
export const DEA_GREEN_COVER_TILE_URL =
  'https://ows.dea.ga.gov.au/wms?service=WMS&version=1.3.0&request=GetMap' +
  '&layers=ga_ls_fc_pc_cyear_3&styles=green_veg_10&crs=EPSG:3857&bbox={bbox-epsg-3857}' +
  '&width=512&height=512&format=image/png&transparent=true';

/**
 * The MapLibre source. The service draws nothing useful below z7, and a 512 px
 * z12 tile (about 8 m a pixel) already oversamples the 30 m data, so deeper
 * zooms scale it up instead of asking for more.
 */
export const DEA_GREEN_COVER_SOURCE: Record<string, unknown> = {
  type: 'raster',
  tiles: [DEA_GREEN_COVER_TILE_URL],
  tileSize: 512,
  minzoom: 7,
  maxzoom: 12,
  bounds: [AU_BOUNDS.minLon, AU_BOUNDS.minLat, AU_BOUNDS.maxLon, AU_BOUNDS.maxLat],
};

/** The service's own colour ramp for the layer, 0% to 100%, for a key. */
export const GREEN_COVER_RAMP = ['#ffffcc', '#c2e699', '#78c679', '#31a354', '#006837'] as const;
