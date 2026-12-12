/**
 * WGS84 / NZGD2000 latitude and longitude to New Zealand Transverse Mercator
 * 2000 (EPSG:2193), the grid LINZ publishes its elevation models in.
 *
 * Krüger's series to fourth order in n (millimetre accuracy across New
 * Zealand), on the GRS80 ellipsoid. NZGD2000 and WGS84 differ by well under a
 * metre, which no 8 m elevation model can see, so the datum shift is ignored.
 */

const A = 6378137;
const F = 1 / 298.257222101;
const LON0 = 173;
const K0 = 0.9996;
const FALSE_EASTING = 1600000;
const FALSE_NORTHING = 10000000;

const N = F / (2 - F);
const N2 = N * N;
const N3 = N2 * N;
const N4 = N3 * N;
/** Rectifying radius. */
const RECT = (A / (1 + N)) * (1 + N2 / 4 + N4 / 64);
const ALPHA = [
  N / 2 - (2 / 3) * N2 + (5 / 16) * N3 + (41 / 180) * N4,
  (13 / 48) * N2 - (3 / 5) * N3 + (557 / 1440) * N4,
  (61 / 240) * N3 - (103 / 140) * N4,
  (49561 / 161280) * N4,
];
const E = Math.sqrt(F * (2 - F));

export interface Nztm {
  /** Easting in metres. */
  x: number;
  /** Northing in metres. */
  y: number;
}

export function toNztm(lat: number, lon: number): Nztm {
  const phi = (lat * Math.PI) / 180;
  const lambda = ((lon - LON0) * Math.PI) / 180;
  // Conformal latitude.
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - E * Math.atanh(E * Math.sin(phi)));
  const xiPrime = Math.atan2(t, Math.cos(lambda));
  const etaPrime = Math.atanh(Math.sin(lambda) / Math.sqrt(1 + t * t));
  let xi = xiPrime;
  let eta = etaPrime;
  for (let j = 1; j <= 4; j++) {
    const a = ALPHA[j - 1];
    xi += a * Math.sin(2 * j * xiPrime) * Math.cosh(2 * j * etaPrime);
    eta += a * Math.cos(2 * j * xiPrime) * Math.sinh(2 * j * etaPrime);
  }
  return {
    x: FALSE_EASTING + K0 * RECT * eta,
    y: FALSE_NORTHING + K0 * RECT * xi,
  };
}
