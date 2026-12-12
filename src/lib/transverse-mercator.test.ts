import { describe, expect, it } from 'vitest';
import {
  GRS80,
  WGS84,
  tmForward,
  tmInverse,
  toMga2020,
  toNztm2000,
  toUtm,
  utmBand,
  utmZone,
  type TmProjection,
} from './transverse-mercator';

/** Degrees, minutes, seconds to signed decimal degrees. */
const dms = (sign: 1 | -1, d: number, m: number, s: number): number => sign * (d + m / 60 + s / 3600);

const MGA55: TmProjection = {
  ellipsoid: GRS80,
  lon0Deg: 147,
  k0: 0.9996,
  falseEasting: 500000,
  falseNorthing: 10000000,
};
const NZTM: TmProjection = {
  ellipsoid: GRS80,
  lon0Deg: 173,
  k0: 0.9996,
  falseEasting: 1600000,
  falseNorthing: 10000000,
};

describe('MGA2020 against the GDA2020 Technical Manual', () => {
  // GDA2020 Technical Manual (ICSM, version 1.x), worked example for the
  // geographic-to-grid computation: Flinders Peak (PM 5793),
  // φ = −37°57′03.72030″, λ = 144°25′29.52440″ → MGA zone 55,
  // E 273 741.297 m, N 5 796 489.777 m.
  const lat = dms(-1, 37, 57, 3.7203);
  const lon = dms(1, 144, 25, 29.5244);

  it('projects Flinders Peak to the millimetre', () => {
    const grid = toMga2020(lat, lon);
    expect(grid.zone).toBe(55);
    expect(Math.abs(grid.easting - 273741.297)).toBeLessThan(0.001);
    expect(Math.abs(grid.northing - 5796489.777)).toBeLessThan(0.001);
    expect(grid.text).toBe('MGA zone 55 273741 E 5796490 N');
    expect(grid.band).toBeNull();
  });

  it('takes Flinders Peak back to the published latitude and longitude', () => {
    const back = tmInverse(273741.297, 5796489.777, MGA55);
    // 1e-8 degrees is about a millimetre; the published grid figures are rounded to one.
    expect(Math.abs(back.lat - lat)).toBeLessThan(2e-8);
    expect(Math.abs(back.lon - lon)).toBeLessThan(2e-8);
  });

  it('gives the same point as UTM to within the GRS80/WGS84 difference', () => {
    const utm = toUtm(lat, lon)!;
    expect(utm.text).toBe('55H 273741 E 5796490 N');
    expect(Math.abs(utm.easting - 273741.297)).toBeLessThan(0.001);
    expect(Math.abs(utm.northing - 5796489.777)).toBeLessThan(0.001);
  });
});

describe('NZTM2000 against LINZ', () => {
  // LINZ, "Projection transformation example points"
  // (https://www.linz.govt.nz/guidance/geodetic-system/understanding-coordinate-conversions/projection-conversions/projection-transformation-example-points,
  // also https://linz.govt.nz/node/6600), NZGD2000 → NZTM2000, published to the centimetre.
  const points = [
    { lat: dms(-1, 41, 43, 44.6973), lon: dms(1, 172, 29, 58.2847), e: 1558376.32, n: 5380181.71 },
    { lat: dms(-1, 44, 40, 24.6238), lon: dms(1, 167, 55, 26.6376), e: 1197666.98, n: 5040771.4 },
  ];

  it.each(points)('projects $lat, $lon to the published centimetre', ({ lat, lon, e, n }) => {
    const grid = toNztm2000(lat, lon);
    expect(Math.abs(grid.easting - e)).toBeLessThanOrEqual(0.005 + 1e-6);
    expect(Math.abs(grid.northing - n)).toBeLessThanOrEqual(0.005 + 1e-6);
    expect(grid.zone).toBeNull();
    expect(grid.band).toBeNull();
  });

  it('formats the grid reference', () => {
    expect(toNztm2000(points[0].lat, points[0].lon).text).toBe('NZTM 1558376 E 5380182 N');
  });

  it('puts the central meridian at the false easting exactly (LINZS25002)', () => {
    for (const lat of [-34, -41.3, -47.2]) {
      expect(toNztm2000(lat, 173).easting).toBe(1600000);
    }
    // And the equator at the false northing.
    expect(toNztm2000(0, 173).northing).toBe(10000000);
  });

  it('stays accurate far from the central meridian', () => {
    // NZTM covers New Zealand on one meridian, so the series has to hold up
    // 10 and 20 degrees out. Reference values from PROJ 9.6 (cs2cs, +proj=tmerc,
    // whose default is the independent Poder/Engsager extended algorithm), to 0.1 mm.
    const ten = tmForward(-40, 183, NZTM);
    expect(Math.abs(ten.easting - 2454342.8423)).toBeLessThan(0.001);
    expect(Math.abs(ten.northing - 5524051.4507)).toBeLessThan(0.001);
    const twenty = tmForward(-30, 193, NZTM);
    expect(Math.abs(twenty.easting - 3548540.5983)).toBeLessThan(0.001);
    expect(Math.abs(twenty.northing - 6506672.0042)).toBeLessThan(0.001);
  });
});

describe('UTM on WGS84', () => {
  it('inverts the GeographicLib GeoConvert example', () => {
    // GeoConvert(1) man page, EXAMPLES (https://geographiclib.sourceforge.io/C++/doc/GeoConvert.1.html):
    // "echo 38SMB4488 | GeoConvert -u => 38n 444500 3688500" and
    // "echo 38SMB4488 | GeoConvert => 33.33424 44.40363" (5 decimals).
    const back = tmInverse(444500, 3688500, {
      ellipsoid: WGS84,
      lon0Deg: 45,
      k0: 0.9996,
      falseEasting: 500000,
      falseNorthing: 0,
    });
    expect(Math.abs(back.lat - 33.33424)).toBeLessThanOrEqual(5e-6);
    expect(Math.abs(back.lon - 44.40363)).toBeLessThanOrEqual(5e-6);
    const forward = toUtm(33.33424, 44.40363)!;
    expect(forward.zone).toBe(38);
    expect(forward.band).toBe('S');
    expect(Math.abs(forward.easting - 444500)).toBeLessThan(1);
    expect(Math.abs(forward.northing - 3688500)).toBeLessThan(1);
  });

  // Cross-check against PROJ 9.6 (cs2cs +proj=utm +datum=WGS84), an independent
  // implementation, at points on and near the trails, to 0.1 mm.
  const projPoints = [
    { name: 'Colorado', lat: 39.7, lon: -105.3, zone: 13, band: 'S', e: 474280.3558, n: 4394504.0279 },
    {
      name: 'Montana, 3.1° from the meridian',
      lat: 47.1,
      lon: -110.9,
      zone: 12,
      band: 'T',
      e: 507588.3609,
      n: 5216281.6959,
    },
    { name: 'Namche Bazaar', lat: 27.8, lon: 86.7, zone: 45, band: 'R', e: 470448.8855, n: 3075083.75 },
    { name: 'Wellington', lat: -41.29, lon: 174.78, zone: 60, band: 'G', e: 314109.2391, n: 5426672.351 },
    { name: 'Sydney', lat: -33.87, lon: 151.21, zone: 56, band: 'H', e: 334435.7061, n: 6250816.3978 },
    { name: 'Shikoku', lat: 33.8, lon: 133.5, zone: 53, band: 'S', e: 361148.3607, n: 3740991.9765 },
    { name: 'near the equator', lat: 0.5, lon: -116.5, zone: 11, band: 'N', e: 555636.088, n: 55267.1556 },
  ];

  it.each(projPoints)('$name matches PROJ to the millimetre', ({ lat, lon, zone, band, e, n }) => {
    const grid = toUtm(lat, lon)!;
    expect(grid.system).toBe('UTM');
    expect(grid.zone).toBe(zone);
    expect(grid.band).toBe(band);
    expect(Math.abs(grid.easting - e)).toBeLessThan(0.001);
    expect(Math.abs(grid.northing - n)).toBeLessThan(0.001);
  });

  it('uses the southern false northing south of the equator', () => {
    expect(toUtm(-0.0001, 3)!.northing).toBeCloseTo(10000000 - 11.06, 1);
    expect(toUtm(0, 3)!.northing).toBe(0);
  });

  it('rounds to whole metres rather than truncating', () => {
    // Flinders Peak's northing is 5 796 489.777: rounded, not cut, to ...490.
    const grid = toUtm(dms(-1, 37, 57, 3.7203), dms(1, 144, 25, 29.5244))!;
    expect(grid.text).toContain('5796490 N');
    expect(grid.text).toContain('273741 E');
  });

  it('is undefined beyond 80°S and 84°N', () => {
    expect(toUtm(-80.01, 0)).toBeNull();
    expect(toUtm(84.01, 0)).toBeNull();
    expect(toUtm(-80, 0)).not.toBeNull();
    expect(toUtm(84, 0)).not.toBeNull();
  });
});

describe('round trips', () => {
  const projections: Array<[string, TmProjection]> = [
    ['MGA zone 55', MGA55],
    ['NZTM', NZTM],
    ['UTM 13N', { ellipsoid: WGS84, lon0Deg: -105, k0: 0.9996, falseEasting: 500000, falseNorthing: 0 }],
  ];

  it.each(projections)('%s: forward then inverse returns the point within 1e-9 degrees', (_name, proj) => {
    // Across a zone and beyond its edge: up to 4.5 degrees either side of the meridian.
    for (let dLat = -60; dLat <= 70; dLat += 6.5) {
      for (const dLon of [-4.5, -3.2, -1, 0, 0.7, 2.9, 3, 4.5]) {
        const lat = dLat + 0.123456;
        const lon = proj.lon0Deg + dLon;
        const { easting, northing } = tmForward(lat, lon, proj);
        const back = tmInverse(easting, northing, proj);
        expect(Math.abs(back.lat - lat)).toBeLessThan(1e-9);
        expect(Math.abs(back.lon - lon)).toBeLessThan(1e-9);
      }
    }
  });

  it('wraps longitude across the antimeridian', () => {
    const proj: TmProjection = { ...NZTM, lon0Deg: 177 };
    const a = tmForward(-40, -179, proj);
    const b = tmForward(-40, 181, proj);
    expect(a.easting).toBeCloseTo(b.easting, 6);
    expect(tmInverse(a.easting, a.northing, proj).lon).toBeCloseTo(-179, 9);
  });
});

describe('utmZone', () => {
  it('numbers 6-degree strips from 180°W', () => {
    expect(utmZone(0, -180)).toBe(1);
    expect(utmZone(0, -174.0001)).toBe(1);
    expect(utmZone(0, -174)).toBe(2);
    expect(utmZone(0, 179.999)).toBe(60);
    expect(utmZone(0, 180)).toBe(1);
    expect(utmZone(-33.87, 151.21)).toBe(56);
    expect(utmZone(-41.29, 174.78)).toBe(60);
  });

  it('widens zone 32 over south-west Norway (band V)', () => {
    expect(utmZone(60, 5)).toBe(32); // Bergen, which plain strips put in 31
    expect(utmZone(56, 3)).toBe(32);
    expect(utmZone(63.99, 11.99)).toBe(32);
    expect(utmZone(60, 2.99)).toBe(31);
    expect(utmZone(64, 5)).toBe(31); // band W: no exception
    expect(utmZone(55.99, 5)).toBe(31);
  });

  it('uses only the odd zones 31-37 around Svalbard (band X)', () => {
    expect(utmZone(78, 5)).toBe(31);
    expect(utmZone(78, 8.99)).toBe(31);
    expect(utmZone(78, 9)).toBe(33);
    expect(utmZone(78.22, 15.65)).toBe(33); // Longyearbyen
    expect(utmZone(78, 21)).toBe(35);
    expect(utmZone(80, 32.99)).toBe(35);
    expect(utmZone(80, 33)).toBe(37);
    expect(utmZone(80, 41.99)).toBe(37);
    expect(utmZone(80, 42)).toBe(38);
    expect(utmZone(71.99, 5)).toBe(31);
    expect(utmZone(71.99, 10)).toBe(32); // band W: no exception
  });
});

describe('utmBand', () => {
  it('letters 8-degree bands from C at 80°S, skipping I and O', () => {
    expect(utmBand(-80)).toBe('C');
    expect(utmBand(-72.01)).toBe('C');
    expect(utmBand(-72)).toBe('D');
    expect(utmBand(-37.95)).toBe('H');
    expect(utmBand(-41.29)).toBe('G');
    expect(utmBand(-0.0001)).toBe('M');
    expect(utmBand(0)).toBe('N');
    expect(utmBand(27.8)).toBe('R');
    expect(utmBand(39.7)).toBe('S');
    expect(utmBand(60)).toBe('V');
    expect(utmBand(64)).toBe('W');
  });

  it('stretches X to 12 degrees, up to 84°N', () => {
    expect(utmBand(72)).toBe('X');
    expect(utmBand(80)).toBe('X');
    expect(utmBand(84)).toBe('X');
  });

  it('gives no band outside 80°S-84°N', () => {
    expect(utmBand(-80.0001)).toBeNull();
    expect(utmBand(84.0001)).toBeNull();
    expect(utmBand(Number.NaN)).toBeNull();
  });
});
