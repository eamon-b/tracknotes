/** EXIF back into a re-encoded JPEG, over real image bytes. */

import { imageKind, withExif } from '../photo-exif';
import { NO_LOCATION, NORTH_WEST, SOUTH_EAST, STRIPPED, STRIPPED_SIDEWAYS } from './fixtures/jpegs';
import { pickerExif, readExif } from './fixtures/read-exif';

const bytes = (base64: string) => Uint8Array.from(Buffer.from(base64, 'base64'));
/** Everything from the quantisation tables on: the picture itself. */
const picture = (jpeg: Uint8Array) => {
  const buf = Buffer.from(jpeg);
  return buf.subarray(buf.indexOf(Buffer.from([0xff, 0xdb]))).toString('hex');
};

it.each([
  ['south and east', SOUTH_EAST, 'S', 'E', 0, 12],
  ['north and west', NORTH_WEST, 'N', 'W', 1, 3],
])('keeps a location %s', (_, source, latRef, lonRef, altitudeRef, altitude) => {
  const out = withExif(bytes(STRIPPED), pickerExif(bytes(source)));
  const gps = readExif(out)!.gps!;
  expect(gps[1]).toEqual([latRef]);
  expect(gps[2]).toEqual([40, 30, 15.25]);
  expect(gps[3]).toEqual([lonRef]);
  expect(gps[4]).toEqual([155, 6, 30.5]);
  expect(gps[5]).toEqual([altitudeRef]);
  expect(gps[6]).toEqual([altitude]);
  expect(gps[7]).toEqual([21, 30, 5]);
  expect(gps[0x1d]).toEqual(['2026:10:01']);
});

it('keeps the capture time and the camera, and leaves the picture alone', () => {
  const out = withExif(bytes(STRIPPED), pickerExif(bytes(SOUTH_EAST)));
  const { image, photo } = readExif(out)!;
  expect(image[0x10f]).toEqual(['Apple']);
  expect(image[0x110]).toEqual(['iPhone test']);
  expect(photo[0x9003]).toEqual(['2026:10:02 07:30:05']);
  expect(photo[0x9011]).toEqual(['+10:00']);
  expect(photo[0x829a]).toEqual([1 / 250]);
  expect(photo[0x8827]).toEqual([64]);
  expect(photo[0xa002]).toBeUndefined(); // the original's width, not this file's
  expect(picture(out)).toBe(picture(bytes(STRIPPED)));
  expect(imageKind(out)).toBe('jpeg');
});

it('writes no location when the photo had none', () => {
  const { gps, photo } = readExif(withExif(bytes(STRIPPED), pickerExif(bytes(NO_LOCATION))))!;
  expect(gps).toBeNull();
  expect(photo[0x9003]).toEqual(['2026:10:02 07:30:05']);
});

it('writes no location at all when its hemisphere is missing or it makes no sense', () => {
  const exif = pickerExif(bytes(SOUTH_EAST));
  for (const bad of [
    { GPSLatitudeRef: undefined },
    { GPSLongitudeRef: undefined },
    { GPSLatitude: undefined },
    { GPSLatitude: -40.5 },
    { GPSLongitude: NaN },
    // A location blanked rather than removed.
    { GPSLatitude: 0, GPSLatitudeRef: '', GPSLongitude: 0, GPSLongitudeRef: '' },
  ]) {
    expect(readExif(withExif(bytes(STRIPPED), { ...exif, ...bad }))!.gps).toBeNull();
  }
});

it.each([
  ['0,0 with N and E', 0, 0],
  ['0/0, should it arrive as NaN', NaN, NaN],
  ['a latitude of 0/0', NaN, 155.5],
  ['a longitude of 0/0', 40.5, NaN],
])('writes no location for a photo saved without a fix: %s', (_, lat, lon) => {
  const exif = {
    ...pickerExif(bytes(SOUTH_EAST)),
    ...{ GPSLatitude: lat, GPSLatitudeRef: 'N', GPSLongitude: lon, GPSLongitudeRef: 'E' },
  };
  const { gps, photo } = readExif(withExif(bytes(STRIPPED), exif))!;
  expect(gps).toBeNull();
  expect(photo[0x9003]).toEqual(['2026:10:02 07:30:05']);
});

it.each([
  ['the equator', 0, 155.5, [0, 0, 0], [155, 30, 0]],
  ['the Greenwich meridian', 51.5, 0, [51, 30, 0], [0, 0, 0]],
])('keeps a position with one zero, on %s', (_, lat, lon, latOut, lonOut) => {
  const exif = {
    ...pickerExif(bytes(SOUTH_EAST)),
    ...{ GPSLatitude: lat, GPSLatitudeRef: 'N', GPSLongitude: lon, GPSLongitudeRef: 'E' },
  };
  const gps = readExif(withExif(bytes(STRIPPED), exif))!.gps!;
  expect([gps[1], gps[2], gps[3], gps[4]]).toEqual([['N'], latOut, ['E'], lonOut]);
});

it('keeps a true position on or beside the equator and the meridian', () => {
  const exif = pickerExif(bytes(SOUTH_EAST));
  const near = { ...exif, GPSLatitude: 0.0001, GPSLongitude: 0, GPSLongitudeRef: 'W' };
  const gps = readExif(withExif(bytes(STRIPPED), near))!.gps!;
  expect([gps[1], gps[2]]).toEqual([['S'], [0, 0, 0.36]]);
  expect([gps[3], gps[4]]).toEqual([['W'], [0, 0, 0]]);
});

it('does not turn a photo whose pixels are already upright', () => {
  const exif = pickerExif(bytes(SOUTH_EAST));
  expect(exif.Orientation).toBe(6);
  expect(readExif(withExif(bytes(STRIPPED), exif))!.image[0x112]).toBeUndefined();
});

it('keeps the turn a re-encoded file says it still needs, once', () => {
  const out = withExif(bytes(STRIPPED_SIDEWAYS), {
    ...pickerExif(bytes(SOUTH_EAST)),
    Orientation: 1,
  });
  expect(readExif(out)!.image[0x112]).toEqual([6]);
  expect(readExif(out)!.gps).not.toBeNull();
});

it('carries a seconds figure that rounds up over to the next minute', () => {
  const exif = { ...pickerExif(bytes(SOUTH_EAST)), GPSLatitude: 40.99999999999 };
  expect(readExif(withExif(bytes(STRIPPED), exif))!.gps![2]).toEqual([41, 0, 0]);
});

it('skips a tag it cannot write, and returns the file as it was when none is left', () => {
  const file = bytes(STRIPPED);
  expect(withExif(file, null)).toBe(file);
  expect(withExif(file, { FNumber: 'f/2', Make: '', ISOSpeedRatings: [] })).toBe(file);
  const out = withExif(file, { Make: 'x'.repeat(70_000), FNumber: 1.78, ExposureBiasValue: -0.5 });
  expect(readExif(out)!.image[0x10f]).toBeUndefined();
  expect(readExif(out)!.photo[0x829d]).toEqual([1.78]);
  expect(readExif(out)!.photo[0x9204]).toEqual([-0.5]);
});
