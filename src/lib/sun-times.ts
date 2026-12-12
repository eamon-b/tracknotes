/**
 * Sunrise and sunset as instants, and how much daylight is left now.
 *
 * `daylight.ts` gives a planned day's *length* only, because a clock time
 * needs a time zone and the trails cross half-hour zones and daylight saving.
 * This module needs no time zone either: it returns UTC instants (epoch
 * milliseconds), which a phone compares with `Date.now()` and formats in
 * whatever zone the phone is in. "Two hours ten of light left" is then right
 * wherever the hiker is and whatever their phone's clock is set to.
 *
 * The maths is the NOAA solar calculator's
 * (https://gml.noaa.gov/grad/solcalc/calcdetails.html, after Meeus,
 * "Astronomical Algorithms"): Julian century, the sun's geometric mean
 * longitude and anomaly, equation of centre, apparent longitude, corrected
 * obliquity, declination, the equation of time, and the hour angle at which
 * the sun's centre is at zenith 90.833° (refraction plus the sun's radius,
 * the convention almanacs publish to). Unlike the spreadsheet, which takes
 * the sun's position once per day, each event is recomputed at its own time,
 * so the result stays within a minute or so of NOAA's own figures. Elevation
 * and terrain are ignored: the sun sets earlier in a valley than the figure
 * says, and later on a summit.
 *
 * `daylight.ts` keeps its own shorter Fourier-series declination; it is a
 * different (cheaper, day-resolution) formula, so nothing is shared.
 */

const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const MINUTE_MS = 60000;
const SUNRISE_ZENITH_DEG = 90.833;

/** The sun's declination (degrees) and the equation of time (minutes) at an instant. */
function solarPosition(ms: number): { declinationDeg: number; equationOfTimeMin: number } {
  const julianDay = ms / DAY_MS + 2440587.5;
  const t = (julianDay - 2451545) / 36525; // Julian centuries since J2000.0

  const meanLongDeg = (((280.46646 + t * (36000.76983 + t * 0.0003032)) % 360) + 360) % 360;
  const meanAnomDeg = 357.52911 + t * (35999.05029 - 0.0001537 * t);
  const eccentricity = 0.016708634 - t * (0.000042037 + 0.0000001267 * t);
  const m = meanAnomDeg * RAD;
  const centreDeg =
    Math.sin(m) * (1.914602 - t * (0.004817 + 0.000014 * t)) +
    Math.sin(2 * m) * (0.019993 - 0.000101 * t) +
    Math.sin(3 * m) * 0.000289;
  const trueLongDeg = meanLongDeg + centreDeg;
  const omega = (125.04 - 1934.136 * t) * RAD;
  const apparentLongDeg = trueLongDeg - 0.00569 - 0.00478 * Math.sin(omega);

  const meanObliquityDeg = 23 + (26 + (21.448 - t * (46.815 + t * (0.00059 - t * 0.001813))) / 60) / 60;
  const obliquity = (meanObliquityDeg + 0.00256 * Math.cos(omega)) * RAD;
  const declination = Math.asin(Math.sin(obliquity) * Math.sin(apparentLongDeg * RAD));

  const y = Math.tan(obliquity / 2) ** 2;
  const l0 = meanLongDeg * RAD;
  const equationOfTime =
    y * Math.sin(2 * l0) -
    2 * eccentricity * Math.sin(m) +
    4 * eccentricity * y * Math.sin(m) * Math.cos(2 * l0) -
    0.5 * y * y * Math.sin(4 * l0) -
    1.25 * eccentricity * eccentricity * Math.sin(2 * m);

  return { declinationDeg: declination / RAD, equationOfTimeMin: (4 * equationOfTime) / RAD };
}

/**
 * Cosine of the sunrise hour angle: above 1 the sun stays below the horizon
 * all day, below -1 it stays above.
 */
function cosSunriseHourAngle(latDeg: number, declinationDeg: number): number {
  // At the poles cos(latitude) is 0; just short of them the answer is the same.
  const phi = Math.max(-89.99, Math.min(89.99, latDeg)) * RAD;
  const delta = declinationDeg * RAD;
  return Math.cos(SUNRISE_ZENITH_DEG * RAD) / (Math.cos(phi) * Math.cos(delta)) - Math.tan(phi) * Math.tan(delta);
}

/** Solar noon (UTC instant) of the solar day starting at `dayStartMs` (00:00 UTC of its date). */
function solarNoon(dayStartMs: number, lonDeg: number): number {
  // Mean noon at this longitude, then corrected by the equation of time taken there.
  let noon = dayStartMs + (720 - 4 * lonDeg) * MINUTE_MS;
  for (let i = 0; i < 2; i++) {
    noon = dayStartMs + (720 - 4 * lonDeg - solarPosition(noon).equationOfTimeMin) * MINUTE_MS;
  }
  return noon;
}

/**
 * Sunrise (`direction` -1) or sunset (+1) near `noonMs`, recomputing the
 * sun's position at the event itself. Null if the sun does not cross the
 * horizon there.
 */
function horizonCrossing(
  noonMs: number,
  latDeg: number,
  lonDeg: number,
  dayStartMs: number,
  direction: -1 | 1
): number | null {
  let event = noonMs;
  for (let i = 0; i < 3; i++) {
    const { declinationDeg, equationOfTimeMin } = solarPosition(event);
    const cosH = cosSunriseHourAngle(latDeg, declinationDeg);
    if (cosH > 1 || cosH < -1) return i === 0 ? null : event;
    const hourAngleDeg = Math.acos(cosH) / RAD;
    // The sun moves 15 degrees of hour angle an hour: 4 minutes a degree.
    event = dayStartMs + (720 - 4 * lonDeg - equationOfTimeMin + direction * 4 * hourAngleDeg) * MINUTE_MS;
  }
  return event;
}

/** Sunrise and sunset of one solar day. */
export interface SunTimes {
  /** UTC instant (epoch ms); null under polar day or night. */
  sunrise: number | null;
  /** UTC instant (epoch ms); null under polar day or night. */
  sunset: number | null;
  /** 'day' when the sun never sets that day, 'night' when it never rises, else null. */
  polar: 'day' | 'night' | null;
}

/** 00:00 UTC of the date of the solar day containing `instantMs` at `lonDeg`. */
function solarDayStart(lonDeg: number, instantMs: number): number {
  const shifted = instantMs + (lonDeg / 15) * 3600000;
  return Math.floor(shifted / DAY_MS) * DAY_MS;
}

function sunTimesForDayStart(latDeg: number, lonDeg: number, dayStartMs: number): SunTimes {
  const noon = solarNoon(dayStartMs, lonDeg);
  const cosH = cosSunriseHourAngle(latDeg, solarPosition(noon).declinationDeg);
  if (cosH > 1) return { sunrise: null, sunset: null, polar: 'night' };
  if (cosH < -1) return { sunrise: null, sunset: null, polar: 'day' };
  return {
    sunrise: horizonCrossing(noon, latDeg, lonDeg, dayStartMs, -1),
    sunset: horizonCrossing(noon, latDeg, lonDeg, dayStartMs, 1),
    polar: null,
  };
}

/**
 * Sunrise and sunset of the solar day containing `instantMs` at this place.
 * The solar day is the UTC calendar date of `instantMs` shifted by local mean
 * time (longitude / 15 hours), so it runs roughly from local midnight to
 * midnight by the sun, whatever the time zone says. That keeps the choice of
 * day right near the date line, where a UTC date would be half a day out.
 */
export function sunTimesForSolarDay(latDeg: number, lonDeg: number, instantMs: number): SunTimes {
  return sunTimesForDayStart(latDeg, lonDeg, solarDayStart(lonDeg, instantMs));
}

/** Where the sun is relative to now. */
export interface DaylightLeft {
  /**
   * 'day' between today's sunrise and sunset; 'night' otherwise; the polar
   * states when the sun does not set or does not rise this solar day.
   */
  state: 'day' | 'night' | 'polar-day' | 'polar-night';
  /** Today's sunset when it is 'day', else null. */
  sunsetMs: number | null;
  /** Milliseconds until that sunset (always > 0) when it is 'day', else null. */
  msToSunset: number | null;
  /**
   * The next sunrise when it is 'night' or 'polar-night' (looking up to a
   * year ahead, so polar night has one too), else null.
   */
  nextSunriseMs: number | null;
}

/** How far ahead to look for the end of a polar night: longer than any on Earth. */
const MAX_SEARCH_DAYS = 200;

/** The first sunrise after `afterMs`, searching day by day from `dayStartMs`. */
function nextSunrise(latDeg: number, lonDeg: number, dayStartMs: number, afterMs: number): number | null {
  for (let d = 0; d <= MAX_SEARCH_DAYS; d++) {
    const { sunrise } = sunTimesForDayStart(latDeg, lonDeg, dayStartMs + d * DAY_MS);
    if (sunrise !== null && sunrise > afterMs) return sunrise;
  }
  return null;
}

/**
 * Daylight left at `nowMs` at this place: the time to sunset by day, the next
 * sunrise by night. It reports the figures and nothing more; whether that is
 * enough light to go on is the hiker's call.
 */
export function daylightLeft(latDeg: number, lonDeg: number, nowMs: number): DaylightLeft {
  const dayStart = solarDayStart(lonDeg, nowMs);
  const today = sunTimesForDayStart(latDeg, lonDeg, dayStart);

  if (today.polar === 'day') return { state: 'polar-day', sunsetMs: null, msToSunset: null, nextSunriseMs: null };
  if (today.polar === 'night') {
    return {
      state: 'polar-night',
      sunsetMs: null,
      msToSunset: null,
      nextSunriseMs: nextSunrise(latDeg, lonDeg, dayStart + DAY_MS, nowMs),
    };
  }

  const { sunrise, sunset } = today;
  if (sunrise !== null && sunset !== null && nowMs >= sunrise && nowMs < sunset) {
    return { state: 'day', sunsetMs: sunset, msToSunset: sunset - nowMs, nextSunriseMs: null };
  }
  return {
    state: 'night',
    sunsetMs: null,
    msToSunset: null,
    nextSunriseMs: nextSunrise(latDeg, lonDeg, dayStart, nowMs),
  };
}
