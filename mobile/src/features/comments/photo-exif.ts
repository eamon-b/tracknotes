/**
 * Puts a photo's EXIF data (where and when it was taken, and the camera's
 * settings) back into a JPEG that was re-encoded without it.
 *
 * iOS only: there the picker re-encodes through `UIImage`, which keeps no
 * metadata, but hands back what the picked photo held as `asset.exif`. Android's
 * picker copies the tags it is given itself. Nothing here looks anything up: a tag the
 * picked photo did not carry (a location its owner withheld) is not written.
 *
 * Pure, over bytes, so it unit-tests in plain Node.
 */

/** `asset.exif` from expo-image-picker on iOS: ImageIO's names, GPS ones prefixed `GPS`. */
export type PickerExif = Record<string, unknown>;

const BYTE = 1;
const ASCII = 2;
const SHORT = 3;
const LONG = 4;
const RATIONAL = 5;
const UNDEFINED = 7;
const SRATIONAL = 10;

interface Entry {
  tag: number;
  type: number;
  count: number;
  data: number[];
}

type Tag = [name: string, tag: number, type: number];

const ORIENTATION = 0x0112;

// Left out on purpose: orientation and pixel size (they describe the original's
// pixels, not these), and anything about a thumbnail or the maker's own notes.
const IMAGE_TAGS: Tag[] = [
  ['ImageDescription', 0x010e, ASCII],
  ['Make', 0x010f, ASCII],
  ['Model', 0x0110, ASCII],
  ['Software', 0x0131, ASCII],
  ['DateTime', 0x0132, ASCII],
  ['Artist', 0x013b, ASCII],
  ['Copyright', 0x8298, ASCII],
];

const PHOTO_TAGS: Tag[] = [
  ['ExposureTime', 0x829a, RATIONAL],
  ['FNumber', 0x829d, RATIONAL],
  ['ExposureProgram', 0x8822, SHORT],
  ['ISOSpeedRatings', 0x8827, SHORT],
  ['DateTimeOriginal', 0x9003, ASCII],
  ['DateTimeDigitized', 0x9004, ASCII],
  ['OffsetTime', 0x9010, ASCII],
  ['OffsetTimeOriginal', 0x9011, ASCII],
  ['OffsetTimeDigitized', 0x9012, ASCII],
  ['ShutterSpeedValue', 0x9201, SRATIONAL],
  ['ApertureValue', 0x9202, RATIONAL],
  ['BrightnessValue', 0x9203, SRATIONAL],
  ['ExposureBiasValue', 0x9204, SRATIONAL],
  ['MeteringMode', 0x9207, SHORT],
  ['Flash', 0x9209, SHORT],
  ['FocalLength', 0x920a, RATIONAL],
  ['SubsecTime', 0x9290, ASCII],
  ['SubsecTimeOriginal', 0x9291, ASCII],
  ['SubsecTimeDigitized', 0x9292, ASCII],
  ['ExposureMode', 0xa402, SHORT],
  ['WhiteBalance', 0xa403, SHORT],
  ['DigitalZoomRatio', 0xa404, RATIONAL],
  ['FocalLenIn35mmFilm', 0xa405, SHORT],
  ['SceneCaptureType', 0xa406, SHORT],
  ['LensSpecification', 0xa432, RATIONAL],
  ['LensMake', 0xa433, ASCII],
  ['LensModel', 0xa434, ASCII],
];

const GPS_TAGS: Tag[] = [
  ['GPSSpeedRef', 0x0c, ASCII],
  ['GPSSpeed', 0x0d, RATIONAL],
  ['GPSTrackRef', 0x0e, ASCII],
  ['GPSTrack', 0x0f, RATIONAL],
  ['GPSImgDirectionRef', 0x10, ASCII],
  ['GPSImgDirection', 0x11, RATIONAL],
  ['GPSDestBearingRef', 0x17, ASCII],
  ['GPSDestBearing', 0x18, RATIONAL],
  ['GPSDateStamp', 0x1d, ASCII],
  ['GPSHPositioningError', 0x1f, RATIONAL],
];

/** A longer text is left out whole: one APP1 segment holds 64 KB at most. */
const MAX_TEXT_BYTES = 2000;

const u16 = (n: number) => [(n >>> 8) & 0xff, n & 0xff];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

/** A number as an EXIF fraction. Exposure times come out as 1/N, the way cameras write them. */
function fraction(value: number): number[] {
  if (Number.isInteger(value)) return [...u32(value), ...u32(1)];
  const size = Math.abs(value);
  const inverse = Math.round(1 / size);
  if (size < 1 && inverse <= 0xffffffff && Math.abs(size * inverse - 1) < 1e-6) {
    return [...u32(Math.sign(value)), ...u32(inverse)];
  }
  const scale = size < 2000 ? 1_000_000 : size < 200_000 ? 10_000 : 1;
  return [...u32(Math.round(value * scale)), ...u32(scale)];
}

function entry(tag: number, type: number, value: unknown): Entry | null {
  if (type === ASCII) {
    if (typeof value !== 'string' || value === '') return null;
    const text = new TextEncoder().encode(value);
    if (text.length > MAX_TEXT_BYTES) return null;
    return { tag, type, count: text.length + 1, data: [...text, 0] };
  }
  const values = (Array.isArray(value) ? value : [value]) as unknown[];
  const [min, max] =
    type === SHORT ? [0, 0xffff] : type === RATIONAL ? [0, 0xffffffff] : [-0x80000000, 0x7fffffff];
  if (values.length === 0 || values.length > 16) return null;
  if (!values.every((v): v is number => typeof v === 'number' && v >= min && v <= max)) return null;
  const data = values.flatMap((v) => (type === SHORT ? u16(Math.round(v)) : fraction(v)));
  return { tag, type, count: values.length, data };
}

function entries(tags: Tag[], exif: PickerExif): Entry[] {
  return tags.flatMap(([name, tag, type]) => entry(tag, type, exif[name]) ?? []);
}

/** Degrees as EXIF's degrees, minutes and seconds (to a ten-thousandth, about 3 mm). */
function degrees(tag: number, value: number): Entry {
  const total = Math.round(value * 3600 * 10_000);
  const minutes = Math.floor(total / 600_000);
  const data = [
    [Math.floor(minutes / 60), 1],
    [minutes % 60, 1],
    [total % 600_000, 10_000],
  ].flatMap(([n, d]) => [...u32(n), ...u32(d)]);
  return { tag, type: RATIONAL, count: 3, data };
}

/**
 * The location, or nothing at all unless it is whole. EXIF keeps the hemisphere
 * apart from an unsigned figure, so a position without its N/S and E/W is not
 * guessed at: an Australian photo would land in the northern hemisphere. Exactly
 * 0,0 is what some cameras write when they have no fix, so it counts as none; one
 * zero alone is a true place. Android's half of this rule is in `patches/`.
 */
function gpsEntries(exif: PickerExif): Entry[] {
  const {
    GPSLatitude: lat,
    GPSLatitudeRef: latRef,
    GPSLongitude: lon,
    GPSLongitudeRef: lonRef,
  } = exif;
  // These refuse NaN too, should a fraction of 0/0 ("unknown") arrive as that.
  if (typeof lat !== 'number' || !(lat >= 0 && lat <= 90)) return [];
  if (typeof lon !== 'number' || !(lon >= 0 && lon <= 180)) return [];
  if (lat === 0 && lon === 0) return [];
  if (latRef !== 'N' && latRef !== 'S') return [];
  if (lonRef !== 'E' && lonRef !== 'W') return [];

  const out: (Entry | null)[] = [
    { tag: 0x00, type: BYTE, count: 4, data: [2, 3, 0, 0] },
    entry(0x01, ASCII, latRef),
    degrees(0x02, lat),
    entry(0x03, ASCII, lonRef),
    degrees(0x04, lon),
  ];
  const altitude = exif.GPSAltitude;
  if (typeof altitude === 'number' && Number.isFinite(altitude)) {
    const below = altitude < 0 || exif.GPSAltitudeRef === 1;
    out.push({ tag: 0x05, type: BYTE, count: 1, data: [below ? 1 : 0] });
    out.push(entry(0x06, RATIONAL, Math.abs(altitude)));
  }
  const time = /^(\d\d):(\d\d):(\d\d(?:\.\d+)?)/.exec(String(exif.GPSTimeStamp ?? ''));
  if (time) out.push(entry(0x07, RATIONAL, time.slice(1).map(Number)));
  out.push(...entries(GPS_TAGS, exif));
  return out.filter((e) => e !== null);
}

/** One directory and the values too long to sit in it, placed `offset` into the TIFF block. */
function directory(list: Entry[], offset: number): number[] {
  const sorted = [...list].sort((a, b) => a.tag - b.tag);
  const head = u16(sorted.length);
  const values: number[] = [];
  const valuesAt = offset + 2 + sorted.length * 12 + 4;
  for (const { tag, type, count, data } of sorted) {
    head.push(...u16(tag), ...u16(type), ...u32(count));
    if (data.length <= 4) {
      head.push(...data, ...[0, 0, 0, 0].slice(data.length));
    } else {
      head.push(...u32(valuesAt + values.length));
      values.push(...data);
      if (values.length % 2) values.push(0);
    }
  }
  return [...head, ...u32(0), ...values];
}

/** The EXIF segment for `exif`, or null when there is nothing in it to write. */
function exifSegment(exif: PickerExif, orientation: number | null): number[] | null {
  const image = entries(IMAGE_TAGS, exif);
  const photo = entries(PHOTO_TAGS, exif);
  const gps = gpsEntries(exif);
  if (image.length + photo.length + gps.length === 0) return null;

  if (orientation !== null) {
    image.push({ tag: ORIENTATION, type: SHORT, count: 1, data: u16(orientation) });
  }
  // "0232", the version that has the time-zone tags.
  photo.push({ tag: 0x9000, type: UNDEFINED, count: 4, data: [0x30, 0x32, 0x33, 0x32] });

  const pointer = (tag: number, to: number): Entry => ({
    tag,
    type: LONG,
    count: 1,
    data: u32(to),
  });
  const withPointers = (photoAt: number, gpsAt: number) => [
    ...image,
    pointer(0x8769, photoAt),
    ...(gps.length > 0 ? [pointer(0x8825, gpsAt)] : []),
  ];
  // The pointers' own size does not depend on where they point.
  const photoAt = 8 + directory(withPointers(0, 0), 8).length;
  const photoBytes = directory(photo, photoAt);
  const gpsAt = photoAt + photoBytes.length;
  const tiff = [
    ...[0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8],
    ...directory(withPointers(photoAt, gpsAt), 8),
    ...photoBytes,
    ...(gps.length > 0 ? directory(gps, gpsAt) : []),
  ];
  return [0xff, 0xe1, ...u16(tiff.length + 8), ...EXIF_HEADER, ...tiff];
}

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"

/** The orientation an EXIF segment's TIFF block gives, or null. */
function readOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 10) return null;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = tiff[0] === 0x49;
  const at = view.getUint32(4, little);
  if (at + 2 > tiff.length) return null;
  const count = view.getUint16(at, little);
  for (let i = 0; i < count; i++) {
    const e = at + 2 + i * 12;
    if (e + 12 > tiff.length) return null;
    if (view.getUint16(e, little) !== ORIENTATION) continue;
    const value = view.getUint16(e + 8, little);
    return value >= 1 && value <= 8 ? value : null;
  }
  return null;
}

/** What an image file really is, from its first bytes. */
export function imageKind(bytes: Uint8Array): 'jpeg' | 'webp' | 'other' {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  const ascii = String.fromCharCode(...bytes.subarray(0, 12));
  return ascii.startsWith('RIFF') && ascii.endsWith('WEBP') ? 'webp' : 'other';
}

/**
 * `jpeg` with `exif` as its EXIF segment, in place of any it had. The pixels are
 * untouched and so is the orientation, which is the file's own: the picker may
 * have turned them upright already, and the original's tag would turn them again.
 */
export function withExif(jpeg: Uint8Array, exif: PickerExif | null | undefined): Uint8Array {
  if (!exif || imageKind(jpeg) !== 'jpeg') return jpeg;

  const kept: Uint8Array[] = [];
  let orientation: number | null = null;
  let insertAt = 0;
  let at = 2;
  // The segments before the picture data: [0xff, marker, length (2 bytes, itself included), …].
  while (at + 4 <= jpeg.length && jpeg[at] === 0xff && jpeg[at + 1] !== 0xda) {
    const end = at + 2 + ((jpeg[at + 2] << 8) | jpeg[at + 3]);
    const marker = jpeg[at + 1];
    const isExif = marker === 0xe1 && EXIF_HEADER.every((b, i) => jpeg[at + 4 + i] === b);
    if (isExif) {
      orientation ??= readOrientation(jpeg.subarray(at + 10, end));
    } else {
      kept.push(jpeg.subarray(at, end));
      // A JFIF header stays first.
      if (marker === 0xe0 && kept.length === 1) insertAt = 1;
    }
    at = end;
  }

  const segment = exifSegment(exif, orientation);
  if (!segment) return jpeg;
  kept.splice(insertAt, 0, Uint8Array.from(segment));

  const parts = [jpeg.subarray(0, 2), ...kept, jpeg.subarray(at)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let to = 0;
  for (const part of parts) {
    out.set(part, to);
    to += part.length;
  }
  return out;
}
