/**
 * Transverse Mercator grid coordinates: UTM, MGA2020 (Australia) and
 * NZTM2000 (New Zealand), the grid references printed on the topographic maps
 * the trails are walked with and the ones search and rescue ask for.
 *
 * The projection is the Krüger series in the form Karney gives it
 * ("Transverse Mercator with an accuracy of a few nanometers", J. Geodesy 85,
 * 2011), carried to sixth order in the third flattening n. This is the
 * formulation the GDA2020 Technical Manual adopts for MGA2020 and LINZ uses
 * for NZTM2000. It is accurate to well under a millimetre anywhere within a
 * UTM zone and stays good to a few millimetres thousands of kilometres from
 * the central meridian. The older Redfearn series, still common in hand-rolled
 * code, drifts by centimetres towards a zone edge and by much more beyond it;
 * NZTM spans all of New Zealand on one central meridian, so its edges matter.
 *
 * Datums: a phone's GPS position is in WGS84 (in practice a recent ITRF
 * realisation). GDA2020 and NZGD2000 are both tied to ITRF and differ from it
 * by a metre or two at today's epoch, which is below what a phone's GPS can
 * resolve, so the position is projected as-is and no datum shift is applied.
 * UTM uses the WGS84 ellipsoid; MGA2020 and NZTM2000 use GRS80, which differs
 * from WGS84 by a tenth of a millimetre in the semi-minor axis.
 *
 * Platform-neutral: plain arithmetic, no dependencies.
 */

/** A reference ellipsoid: semi-major axis `a` in metres and flattening `f`. */
export interface Ellipsoid {
  a: number;
  f: number;
}

/** The World Geodetic System 1984 ellipsoid, which GPS and UTM use. */
export const WGS84: Ellipsoid = { a: 6378137, f: 1 / 298.257223563 };

/** The Geodetic Reference System 1980 ellipsoid, which GDA2020 and NZGD2000 use. */
export const GRS80: Ellipsoid = { a: 6378137, f: 1 / 298.257222101 };

/**
 * A transverse Mercator projection with its origin latitude on the equator
 * (true of UTM, MGA and NZTM): ellipsoid, central meridian in degrees, scale
 * factor on the central meridian, and the false easting and northing in
 * metres added to every coordinate.
 */
export interface TmProjection {
  ellipsoid: Ellipsoid;
  lon0Deg: number;
  k0: number;
  falseEasting: number;
  falseNorthing: number;
}

const RAD = Math.PI / 180;

/**
 * Everything about an ellipsoid the series needs, worked out once per
 * ellipsoid: eccentricity, the rectifying radius A (2πA is the meridian's
 * length) and the Krüger coefficients alpha (forward) and beta (inverse),
 * Karney 2011 equations (14), (35) and (36) to order n^6.
 */
interface SeriesConstants {
  e: number;
  e2: number;
  A: number;
  alpha: readonly number[];
  beta: readonly number[];
}

const seriesCache = new Map<string, SeriesConstants>();

function seriesFor(ellipsoid: Ellipsoid): SeriesConstants {
  const key = `${ellipsoid.a}/${ellipsoid.f}`;
  const cached = seriesCache.get(key);
  if (cached) return cached;

  const { a, f } = ellipsoid;
  const n = f / (2 - f);
  const n2 = n * n;
  const n3 = n2 * n;
  const n4 = n3 * n;
  const n5 = n4 * n;
  const n6 = n5 * n;
  const e2 = f * (2 - f);

  const A = (a / (1 + n)) * (1 + n2 / 4 + n4 / 64 + n6 / 256);

  // Index 0 is unused so that alpha[j] multiplies the 2j-th harmonic, as in the paper.
  const alpha = [
    0,
    n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4 - (127 / 288) * n5 + (7891 / 37800) * n6,
    (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4 + (281 / 630) * n5 - (1983433 / 1935360) * n6,
    (61 / 240) * n3 - (103 / 140) * n4 + (15061 / 26880) * n5 + (167603 / 181440) * n6,
    (49561 / 161280) * n4 - (179 / 168) * n5 + (6601661 / 7257600) * n6,
    (34729 / 80640) * n5 - (3418889 / 1995840) * n6,
    (212378941 / 319334400) * n6,
  ];
  const beta = [
    0,
    n / 2 - (2 / 3) * n2 + (37 / 96) * n3 - (1 / 360) * n4 - (81 / 512) * n5 + (96199 / 604800) * n6,
    (1 / 48) * n2 + (1 / 15) * n3 - (437 / 1440) * n4 + (46 / 105) * n5 - (1118711 / 3870720) * n6,
    (17 / 480) * n3 - (37 / 840) * n4 - (209 / 4480) * n5 + (5569 / 90720) * n6,
    (4397 / 161280) * n4 - (11 / 504) * n5 - (830251 / 7257600) * n6,
    (4583 / 161280) * n5 - (108847 / 3991680) * n6,
    (20648693 / 638668800) * n6,
  ];

  const constants: SeriesConstants = { e: Math.sqrt(e2), e2, A, alpha, beta };
  seriesCache.set(key, constants);
  return constants;
}

/** Longitude difference from the central meridian, wrapped into [-180, 180). */
function deltaLonDeg(lonDeg: number, lon0Deg: number): number {
  const d = (((lonDeg - lon0Deg + 180) % 360) + 360) % 360;
  return d - 180;
}

/**
 * tan of the conformal latitude from tan of the geodetic latitude (Karney 2011
 * eq. 7-9). Working in tangents rather than angles keeps full precision near
 * the poles.
 */
function conformalTan(tau: number, e: number): number {
  const sigma = Math.sinh(e * Math.atanh((e * tau) / Math.hypot(1, tau)));
  return tau * Math.hypot(1, sigma) - sigma * Math.hypot(1, tau);
}

/** Geographic (degrees) to grid (metres) on a transverse Mercator projection. */
export function tmForward(latDeg: number, lonDeg: number, proj: TmProjection): { easting: number; northing: number } {
  const { e, A, alpha } = seriesFor(proj.ellipsoid);
  const phi = latDeg * RAD;
  const lambda = deltaLonDeg(lonDeg, proj.lon0Deg) * RAD;

  const tauPrime = conformalTan(Math.tan(phi), e);
  const cosLambda = Math.cos(lambda);
  // Gauss-Schreiber coordinates on the conformal sphere (Karney eq. 10).
  const xiPrime = Math.atan2(tauPrime, cosLambda);
  const etaPrime = Math.asinh(Math.sin(lambda) / Math.hypot(tauPrime, cosLambda));

  // Krüger's series takes the sphere to the ellipsoid (Karney eq. 11).
  let xi = xiPrime;
  let eta = etaPrime;
  for (let j = 1; j <= 6; j++) {
    xi += alpha[j] * Math.sin(2 * j * xiPrime) * Math.cosh(2 * j * etaPrime);
    eta += alpha[j] * Math.cos(2 * j * xiPrime) * Math.sinh(2 * j * etaPrime);
  }

  return {
    easting: proj.falseEasting + proj.k0 * A * eta,
    northing: proj.falseNorthing + proj.k0 * A * xi,
  };
}

/**
 * Grid (metres) to geographic (degrees) on a transverse Mercator projection:
 * the reverse series (Karney eq. 15) then Newton's method for the geodetic
 * latitude from the conformal one (Karney eq. 19-21), which converges to
 * machine precision in two or three steps.
 */
export function tmInverse(easting: number, northing: number, proj: TmProjection): { lat: number; lon: number } {
  const { e, e2, A, beta } = seriesFor(proj.ellipsoid);
  const xi = (northing - proj.falseNorthing) / (proj.k0 * A);
  const eta = (easting - proj.falseEasting) / (proj.k0 * A);

  let xiPrime = xi;
  let etaPrime = eta;
  for (let j = 1; j <= 6; j++) {
    xiPrime -= beta[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    etaPrime -= beta[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }

  const sinhEta = Math.sinh(etaPrime);
  const cosXi = Math.cos(xiPrime);
  const tauPrime = Math.sin(xiPrime) / Math.hypot(sinhEta, cosXi);
  const lambda = Math.atan2(sinhEta, cosXi);

  let tau = tauPrime;
  for (let i = 0; i < 10; i++) {
    const tauIPrime = conformalTan(tau, e);
    const delta =
      ((tauPrime - tauIPrime) / Math.hypot(1, tauIPrime)) *
      ((1 + (1 - e2) * tau * tau) / ((1 - e2) * Math.hypot(1, tau)));
    tau += delta;
    if (Math.abs(delta) <= 1e-14 * Math.max(1, Math.abs(tau))) break;
  }

  const lon = deltaLonDeg(proj.lon0Deg + lambda / RAD, 0);
  return { lat: Math.atan(tau) / RAD, lon };
}

/**
 * The UTM zone (1-60) of a position: 6-degree strips eastward from 180°W,
 * with the two exceptions the grid has always had. South-west Norway (band V,
 * 56-64°N, 3-12°E) is zone 32 throughout, and around Svalbard (band X,
 * 72-84°N) zones 32, 34 and 36 are not used: 0-9°E is 31, 9-21°E 33,
 * 21-33°E 35 and 33-42°E 37.
 */
export function utmZone(latDeg: number, lonDeg: number): number {
  const lon = deltaLonDeg(lonDeg, 0);
  if (latDeg >= 56 && latDeg < 64 && lon >= 3 && lon < 12) return 32;
  if (latDeg >= 72 && latDeg <= 84 && lon >= 0 && lon < 42) {
    if (lon < 9) return 31;
    if (lon < 21) return 33;
    if (lon < 33) return 35;
    return 37;
  }
  return Math.floor((lon + 180) / 6) + 1;
}

const BAND_LETTERS = 'CDEFGHJKLMNPQRSTUVWX';

/**
 * The MGRS latitude band letter: 8-degree bands C to X from 80°S (I and O are
 * skipped), with X stretched to 12 degrees so it reaches 84°N. Null outside
 * 80°S-84°N, where UTM gives way to the polar stereographic grid.
 */
export function utmBand(latDeg: number): string | null {
  if (!(latDeg >= -80 && latDeg <= 84)) return null;
  const index = Math.min(Math.floor((latDeg + 80) / 8), BAND_LETTERS.length - 1);
  return BAND_LETTERS[index];
}

/** A grid reference ready to show: the system, its numbers and a formatted line. */
export interface GridRef {
  system: 'UTM' | 'MGA2020' | 'NZTM2000';
  /** UTM or MGA zone; null for NZTM, which has one central meridian. */
  zone: number | null;
  /** MGRS latitude band letter, given with UTM only. */
  band: string | null;
  /** Metres. */
  easting: number;
  /** Metres. */
  northing: number;
  /** For example `55H 273741 E 5796490 N`: whole metres, rounded. */
  text: string;
}

/** Central meridian of a 6-degree UTM/MGA zone. */
function zoneCentralMeridian(zone: number): number {
  return zone * 6 - 183;
}

const metres = (value: number): string => String(Math.round(value));

/**
 * UTM on WGS84 (scale 0.9996, false easting 500 000 m, false northing 0 in
 * the northern hemisphere and 10 000 000 m in the southern). Null outside
 * 80°S-84°N, where UTM is not defined.
 */
export function toUtm(latDeg: number, lonDeg: number): GridRef | null {
  const band = utmBand(latDeg);
  if (band === null) return null;
  const zone = utmZone(latDeg, lonDeg);
  const { easting, northing } = tmForward(latDeg, lonDeg, {
    ellipsoid: WGS84,
    lon0Deg: zoneCentralMeridian(zone),
    k0: 0.9996,
    falseEasting: 500000,
    falseNorthing: latDeg < 0 ? 10000000 : 0,
  });
  return {
    system: 'UTM',
    zone,
    band,
    easting,
    northing,
    text: `${zone}${band} ${metres(easting)} E ${metres(northing)} N`,
  };
}

/**
 * Map Grid of Australia 2020: UTM's parameters on GRS80, southern hemisphere
 * false northing. The zone comes from the longitude alone (MGA has no Norway
 * or Svalbard exceptions); mainland Australia and Tasmania lie in zones 49-56
 * and the external territories extend that to 46-59.
 */
export function toMga2020(latDeg: number, lonDeg: number): GridRef {
  const zone = Math.floor((deltaLonDeg(lonDeg, 0) + 180) / 6) + 1;
  const { easting, northing } = tmForward(latDeg, lonDeg, {
    ellipsoid: GRS80,
    lon0Deg: zoneCentralMeridian(zone),
    k0: 0.9996,
    falseEasting: 500000,
    falseNorthing: 10000000,
  });
  return {
    system: 'MGA2020',
    zone,
    band: null,
    easting,
    northing,
    text: `MGA zone ${zone} ${metres(easting)} E ${metres(northing)} N`,
  };
}

/** The NZTM2000 projection as LINZ defines it (LINZS25002). */
const NZTM2000: TmProjection = {
  ellipsoid: GRS80,
  lon0Deg: 173,
  k0: 0.9996,
  falseEasting: 1600000,
  falseNorthing: 10000000,
};

/**
 * New Zealand Transverse Mercator 2000: one projection for the whole country,
 * central meridian 173°E, scale 0.9996, false easting 1 600 000 m and false
 * northing 10 000 000 m, on GRS80. The grid Topo50 maps are printed on.
 */
export function toNztm2000(latDeg: number, lonDeg: number): GridRef {
  const { easting, northing } = tmForward(latDeg, lonDeg, NZTM2000);
  return {
    system: 'NZTM2000',
    zone: null,
    band: null,
    easting,
    northing,
    text: `NZTM ${metres(easting)} E ${metres(northing)} N`,
  };
}
