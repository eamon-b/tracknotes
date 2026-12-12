/**
 * Open Location Code ("Plus Code") encoding: a position as a short code such
 * as `4RRH46J5+X6`, which emergency services and map apps accept and which
 * reads aloud more reliably than a pair of decimals.
 *
 * Written from the public specification (Apache-2.0):
 * https://github.com/google/open-location-code/blob/main/Documentation/Specification/specification.md
 *
 * Encoding only: the app shows a hiker's own position as a code and never has
 * to read one back.
 *
 * Like the reference implementations, the position is first turned into
 * whole multiples of the finest cell (1/2.5e7 degree of latitude, 1/8.192e6
 * of longitude) and every digit is then taken by integer division, so no
 * floating-point error can creep in digit by digit. The integers stay below
 * 2^53, so plain numbers hold them exactly.
 */

/** The 20 digits, chosen to avoid vowels and look-alike characters. */
const ALPHABET = '23456789CFGHJMPQRVWX';
const BASE = 20;
const SEPARATOR = '+';
const SEPARATOR_POSITION = 8;
const PADDING = '0';

/** Digits in the pair section (alternating latitude/longitude base-20 digits). */
const PAIR_CODE_LENGTH = 10;
/** Most significant digits a code may have; longer requests are cut to this. */
const MAX_DIGIT_COUNT = 15;
const GRID_CODE_LENGTH = MAX_DIGIT_COUNT - PAIR_CODE_LENGTH;
const GRID_ROWS = 5;
const GRID_COLUMNS = 4;

const LATITUDE_MAX = 90;
const LONGITUDE_MAX = 180;
/** Finest cells per degree: 20^3 from the pairs below one degree, then 5^5 or 4^5 from the grid. */
const FINAL_LAT_PRECISION = 8000 * GRID_ROWS ** GRID_CODE_LENGTH; // 2.5e7
const FINAL_LNG_PRECISION = 8000 * GRID_COLUMNS ** GRID_CODE_LENGTH; // 8.192e6

/**
 * The position as whole finest cells counted from 90°S and 180°W: latitude
 * clipped into [0, 180 * 2.5e7), so 90°N falls in the topmost cell (a code
 * must name a cell that exists), and longitude wrapped into [0, 360 * 8.192e6).
 *
 * Exported for the tests, which check this stage on its own against the
 * reference test data.
 */
export function plusCodeIntegers(latDeg: number, lonDeg: number): [number, number] {
  const latSpan = 2 * LATITUDE_MAX * FINAL_LAT_PRECISION;
  let lat = Math.floor(latDeg * FINAL_LAT_PRECISION) + LATITUDE_MAX * FINAL_LAT_PRECISION;
  if (lat < 0) lat = 0;
  else if (lat >= latSpan) lat = latSpan - 1;

  const lngSpan = 2 * LONGITUDE_MAX * FINAL_LNG_PRECISION;
  const lng = Math.floor(lonDeg * FINAL_LNG_PRECISION) + LONGITUDE_MAX * FINAL_LNG_PRECISION;
  return [lat, ((lng % lngSpan) + lngSpan) % lngSpan];
}

/** The code length actually produced, or a RangeError for one the spec does not allow. */
function checkedLength(codeLength: number): number {
  if (!Number.isInteger(codeLength) || codeLength < 2 || (codeLength < PAIR_CODE_LENGTH && codeLength % 2 === 1)) {
    throw new RangeError(`Invalid Plus Code length: ${codeLength}`);
  }
  // The spec caps precision at 15 digits; asking for more gives the 15-digit code.
  return Math.min(codeLength, MAX_DIGIT_COUNT);
}

/**
 * Encode cell integers from `plusCodeIntegers`. Exported for the tests, which
 * check the digit stage exactly against the reference integers.
 */
export function encodePlusCodeIntegers(latInt: number, lngInt: number, codeLength = PAIR_CODE_LENGTH): string {
  const length = checkedLength(codeLength);
  let lat = latInt;
  let lng = lngInt;

  // Grid digits, least significant first: each splits a cell 5 rows by 4 columns.
  let grid = '';
  if (length > PAIR_CODE_LENGTH) {
    for (let i = 0; i < GRID_CODE_LENGTH; i++) {
      grid = ALPHABET[(lat % GRID_ROWS) * GRID_COLUMNS + (lng % GRID_COLUMNS)] + grid;
      lat = Math.floor(lat / GRID_ROWS);
      lng = Math.floor(lng / GRID_COLUMNS);
    }
  } else {
    lat = Math.floor(lat / GRID_ROWS ** GRID_CODE_LENGTH);
    lng = Math.floor(lng / GRID_COLUMNS ** GRID_CODE_LENGTH);
  }

  // Pair digits, least significant first: base 20, latitude before longitude in each pair.
  let pairs = '';
  for (let i = 0; i < PAIR_CODE_LENGTH / 2; i++) {
    pairs = ALPHABET[lat % BASE] + ALPHABET[lng % BASE] + pairs;
    lat = Math.floor(lat / BASE);
    lng = Math.floor(lng / BASE);
  }

  const digits = (pairs + grid).slice(0, length);
  if (length >= SEPARATOR_POSITION) {
    return digits.slice(0, SEPARATOR_POSITION) + SEPARATOR + digits.slice(SEPARATOR_POSITION);
  }
  // Short codes are padded with zeros up to the separator, which always follows the eighth character.
  return digits + PADDING.repeat(SEPARATOR_POSITION - length) + SEPARATOR;
}

/**
 * The Plus Code of a position. `codeLength` is the number of significant
 * digits: 2, 4, 6 or 8 (padded with `0` before the `+`), or 10 and up. The
 * default 10 is a cell about 14 m square; each digit past 10 divides it by 20
 * (5 rows by 4 columns). Lengths over 15 give the 15-digit code, as the
 * specification and its reference implementations do; any other length
 * throws a RangeError.
 */
export function encodePlusCode(latDeg: number, lonDeg: number, codeLength = PAIR_CODE_LENGTH): string {
  if (!Number.isFinite(latDeg) || !Number.isFinite(lonDeg)) {
    throw new RangeError('Plus Code position must be finite');
  }
  const [lat, lng] = plusCodeIntegers(latDeg, lonDeg);
  return encodePlusCodeIntegers(lat, lng, codeLength);
}
