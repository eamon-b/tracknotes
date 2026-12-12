import { describe, expect, it } from 'vitest';
import { daylightLeft, sunTimesForSolarDay } from './sun-times';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;

/** A local clock time at a fixed UTC offset (hours) as a UTC instant. */
function localToUtc(isoDate: string, hhmm: string, utcOffsetHours: number): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, hh, mm) - utcOffsetHours * HOUR;
}

/** An instant near local solar noon of a date at a longitude: well inside that solar day. */
const nearSolarNoon = (isoDate: string, lonDeg: number): number =>
  localToUtc(isoDate, '12:00', 0) - (lonDeg / 15) * HOUR;

describe('sunTimesForSolarDay against the US Naval Observatory', () => {
  // Rise and set times from the USNO Astronomical Applications "one day"
  // service (https://aa.usno.navy.mil/api/rstt/oneday?date=<date>&coords=<lat>,<lon>&tz=<offset>),
  // fetched 2026-12-13. USNO publishes to the minute (rounded) in the
  // standard-time offset given, for the sun's upper limb at the horizon
  // with standard refraction, the same convention as NOAA's 90.833° zenith.
  // Columns: place, latitude, longitude, UTC offset, local date, rise, set.
  const USNO: Array<[string, number, number, number, string, string, string]> = [
    ['Sydney', -33.87, 151.21, 10, '2026-03-20', '05:58', '18:07'],
    ['Sydney', -33.87, 151.21, 10, '2026-06-21', '07:00', '16:54'],
    ['Sydney', -33.87, 151.21, 10, '2026-09-23', '05:44', '17:52'],
    ['Sydney', -33.87, 151.21, 10, '2026-12-22', '04:41', '19:06'],
    ['Sydney', -33.87, 151.21, 10, '2027-02-10', '05:25', '18:53'],
    ['Wellington', -41.29, 174.78, 12, '2026-03-20', '06:23', '18:33'],
    ['Wellington', -41.29, 174.78, 12, '2026-06-21', '07:47', '16:58'],
    ['Wellington', -41.29, 174.78, 12, '2026-09-23', '06:09', '18:18'],
    ['Wellington', -41.29, 174.78, 12, '2026-12-22', '04:44', '19:54'],
    ['Wellington', -41.29, 174.78, 12, '2027-02-10', '05:38', '19:32'],
    ['Denver', 39.7, -105, -7, '2026-03-20', '06:03', '18:12'],
    ['Denver', 39.7, -105, -7, '2026-06-21', '04:32', '19:31'],
    ['Denver', 39.7, -105, -7, '2026-09-23', '05:49', '17:55'],
    ['Denver', 39.7, -105, -7, '2026-12-22', '07:18', '16:40'],
    ['Denver', 39.7, -105, -7, '2027-02-10', '06:59', '17:30'],
    ['Shikoku', 33.8, 133.5, 9, '2026-03-20', '06:10', '18:17'],
    ['Shikoku', 33.8, 133.5, 9, '2026-06-21', '04:56', '19:20'],
    ['Shikoku', 33.8, 133.5, 9, '2026-09-23', '05:54', '18:02'],
    ['Shikoku', 33.8, 133.5, 9, '2026-12-22', '07:07', '17:02'],
    ['Shikoku', 33.8, 133.5, 9, '2027-02-10', '06:56', '17:45'],
    ['Namche', 27.8, 86.7, 6, '2026-03-20', '06:18', '18:24'],
    ['Namche', 27.8, 86.7, 6, '2026-06-21', '05:18', '19:12'],
    ['Namche', 27.8, 86.7, 6, '2026-09-23', '06:02', '18:09'],
    ['Namche', 27.8, 86.7, 6, '2026-12-22', '07:00', '17:23'],
    ['Namche', 27.8, 86.7, 6, '2027-02-10', '06:55', '18:00'],
  ];

  it.each(USNO)('%s %s, %s on %s (UTC%s): rise %s, set %s', (_name, lat, lon, tz, date, rise, set) => {
    const times = sunTimesForSolarDay(lat, lon, nearSolarNoon(date, lon));
    expect(times.polar).toBeNull();
    // Within a minute: USNO rounds to the minute, and the worst row here is 31 s off.
    expect(Math.abs(times.sunrise! - localToUtc(date, rise, tz))).toBeLessThan(MINUTE);
    expect(Math.abs(times.sunset! - localToUtc(date, set, tz))).toBeLessThan(MINUTE);
  });

  it('gives the same day for any instant within the solar day', () => {
    const lon = 151.21;
    const base = sunTimesForSolarDay(-33.87, lon, nearSolarNoon('2026-06-21', lon));
    for (const offsetHours of [-11.5, -6, 0, 6, 11.5]) {
      const times = sunTimesForSolarDay(-33.87, lon, nearSolarNoon('2026-06-21', lon) + offsetHours * HOUR);
      expect(times).toEqual(base);
    }
    const nextDay = sunTimesForSolarDay(-33.87, lon, nearSolarNoon('2026-06-21', lon) + 12.5 * HOUR);
    expect(nextDay.sunrise! - base.sunrise!).toBeGreaterThan(23 * HOUR);
  });
});

describe('the solar day near the date line', () => {
  // USNO (as above) at 17°S: 179.9°E on 21 June 2026 (UTC+12) rises 06:29;
  // 179.9°W on 21 June 2026 (UTC-12) rises 06:28 and sets 17:35.
  it('picks the local date east of the line, not the UTC date', () => {
    // 00:00 UTC on 21 June is about noon on 21 June at 179.9°E.
    const times = sunTimesForSolarDay(-17, 179.9, Date.UTC(2026, 5, 21, 0, 0));
    expect(Math.abs(times.sunrise! - localToUtc('2026-06-21', '06:29', 12))).toBeLessThan(1.5 * MINUTE);
    // That sunrise is on 20 June by UTC.
    expect(new Date(times.sunrise!).getUTCDate()).toBe(20);
  });

  it('picks the local date west of the line, not the UTC date', () => {
    // 23:00 UTC on 21 June is about 11:00 on 21 June at 179.9°W.
    const times = sunTimesForSolarDay(-17, -179.9, Date.UTC(2026, 5, 21, 23, 0));
    expect(Math.abs(times.sunrise! - localToUtc('2026-06-21', '06:28', -12))).toBeLessThan(1.5 * MINUTE);
    expect(Math.abs(times.sunset! - localToUtc('2026-06-21', '17:35', -12))).toBeLessThan(1.5 * MINUTE);
  });

  it('gives the same physical sunrise either side of the line at one instant', () => {
    // 0.2 degrees apart, so a few seconds; the dates they belong to differ by one.
    const instant = Date.UTC(2026, 5, 21, 0, 0);
    const east = sunTimesForSolarDay(-17, 179.9, instant);
    const west = sunTimesForSolarDay(-17, -179.9, instant);
    expect(Math.abs(east.sunrise! - west.sunrise!)).toBeLessThan(2 * MINUTE);
  });
});

describe('polar day and night', () => {
  // USNO (as above) for Tromsø, 69.65°N 18.96°E: "continuously above the
  // horizon" on 21 June 2026, "continuously below" on 21 December 2026, and
  // on 1 March 2026 (UTC+1) rise 07:10, set 16:45.
  const lat = 69.65;
  const lon = 18.96;

  it('has no sunset under the midnight sun', () => {
    expect(sunTimesForSolarDay(lat, lon, Date.UTC(2026, 5, 21, 12))).toEqual({
      sunrise: null,
      sunset: null,
      polar: 'day',
    });
  });

  it('has no sunrise in the polar night', () => {
    expect(sunTimesForSolarDay(lat, lon, Date.UTC(2026, 11, 21, 12))).toEqual({
      sunrise: null,
      sunset: null,
      polar: 'night',
    });
  });

  it('rises and sets on 1 March', () => {
    const times = sunTimesForSolarDay(lat, lon, Date.UTC(2026, 2, 1, 11));
    expect(Math.abs(times.sunrise! - localToUtc('2026-03-01', '07:10', 1))).toBeLessThan(2 * MINUTE);
    expect(Math.abs(times.sunset! - localToUtc('2026-03-01', '16:45', 1))).toBeLessThan(2 * MINUTE);
  });

  it('handles the poles themselves', () => {
    expect(sunTimesForSolarDay(90, 0, Date.UTC(2026, 5, 21, 12)).polar).toBe('day');
    expect(sunTimesForSolarDay(-90, 0, Date.UTC(2026, 5, 21, 12)).polar).toBe('night');
  });
});

describe('daylightLeft', () => {
  // Sydney, 21 June 2026 (UTC+10): USNO rise 07:00, set 16:54.
  const lat = -33.87;
  const lon = 151.21;
  const today = sunTimesForSolarDay(lat, lon, nearSolarNoon('2026-06-21', lon));
  const sunrise = today.sunrise!;
  const sunset = today.sunset!;

  it('counts down to sunset by day', () => {
    const now = localToUtc('2026-06-21', '14:54', 10);
    const left = daylightLeft(lat, lon, now);
    expect(left.state).toBe('day');
    expect(left.sunsetMs).toBe(sunset);
    expect(left.msToSunset).toBe(sunset - now);
    expect(Math.abs(left.msToSunset! - 2 * HOUR)).toBeLessThan(1.5 * MINUTE);
    expect(left.nextSunriseMs).toBeNull();
  });

  it('is day from the instant of sunrise to just before sunset', () => {
    expect(daylightLeft(lat, lon, sunrise).state).toBe('day');
    const last = daylightLeft(lat, lon, sunset - 1);
    expect(last.state).toBe('day');
    expect(last.msToSunset).toBe(1);
  });

  it('is night at sunset, with the next morning sunrise', () => {
    const left = daylightLeft(lat, lon, sunset);
    expect(left.state).toBe('night');
    expect(left.sunsetMs).toBeNull();
    expect(left.msToSunset).toBeNull();
    const next = sunTimesForSolarDay(lat, lon, nearSolarNoon('2026-06-22', lon)).sunrise!;
    expect(left.nextSunriseMs).toBe(next);
    expect(Math.abs(next - localToUtc('2026-06-22', '07:00', 10))).toBeLessThan(1.5 * MINUTE);
  });

  it('is night before dawn, with that morning sunrise', () => {
    const left = daylightLeft(lat, lon, localToUtc('2026-06-21', '05:00', 10));
    expect(left.state).toBe('night');
    expect(left.nextSunriseMs).toBe(sunrise);
    expect(daylightLeft(lat, lon, sunrise - 1).nextSunriseMs).toBe(sunrise);
  });

  it('is night just after local midnight, looking to that morning', () => {
    const left = daylightLeft(lat, lon, localToUtc('2026-06-21', '00:30', 10));
    expect(left.state).toBe('night');
    expect(left.nextSunriseMs).toBe(sunrise);
  });

  it('reports the midnight sun with no sunset', () => {
    expect(daylightLeft(69.65, 18.96, Date.UTC(2026, 5, 21, 23))).toEqual({
      state: 'polar-day',
      sunsetMs: null,
      msToSunset: null,
      nextSunriseMs: null,
    });
  });

  it('finds the first sunrise after the polar night', () => {
    const left = daylightLeft(69.65, 18.96, Date.UTC(2026, 11, 21, 12));
    expect(left.state).toBe('polar-night');
    expect(left.sunsetMs).toBeNull();
    expect(left.msToSunset).toBeNull();
    // The sun returns to Tromsø in mid-January.
    expect(left.nextSunriseMs!).toBeGreaterThan(Date.UTC(2027, 0, 10));
    expect(left.nextSunriseMs!).toBeLessThan(Date.UTC(2027, 0, 20));
  });
});
