/**
 * A small EXIF reader for the photo tests, written apart from the writer it
 * checks. `pickerExif` shapes the result the way the iOS picker's
 * `ImageUtils.readExifFrom` does (ImageIO's names, unsigned decimal degrees).
 */

type Values = (number | string)[];
type Ifd = Record<number, Values>;

export function readExif(jpeg: Uint8Array): { image: Ifd; photo: Ifd; gps: Ifd | null } | null {
  const view = new DataView(jpeg.buffer, jpeg.byteOffset, jpeg.byteLength);
  let tiff = -1;
  for (let at = 2; view.getUint16(at) !== 0xffda; at += 2 + view.getUint16(at + 2)) {
    if (view.getUint16(at) !== 0xffe1 || view.getUint32(at + 4) !== 0x45786966) continue;
    if (tiff !== -1) throw new Error('two EXIF segments');
    tiff = at + 10;
  }
  if (tiff === -1) return null;
  const little = view.getUint16(tiff) === 0x4949;
  const u16 = (o: number) => view.getUint16(tiff + o, little);
  const u32 = (o: number) => view.getUint32(tiff + o, little);
  const i32 = (o: number) => view.getInt32(tiff + o, little);

  const ifd = (start: number): Ifd => {
    const out: Ifd = {};
    for (let i = 0; i < u16(start); i++) {
      const e = start + 2 + i * 12;
      const [tag, type, count] = [u16(e), u16(e + 2), u32(e + 4)];
      const size = [0, 1, 1, 2, 4, 8, 0, 1, 0, 0, 8][type] * count;
      const from = size <= 4 ? e + 8 : u32(e + 8);
      const each = (width: number, read: (o: number) => number) =>
        Array.from({ length: count }, (_, n) => read(from + n * width));
      if (type === 2) {
        const text = each(1, (o) => view.getUint8(tiff + o));
        out[tag] = [new TextDecoder().decode(Uint8Array.from(text.slice(0, -1)))];
      } else if (type === 3) out[tag] = each(2, u16);
      else if (type === 4) out[tag] = each(4, u32);
      else if (type === 5) out[tag] = each(8, (o) => u32(o) / u32(o + 4));
      else if (type === 10) out[tag] = each(8, (o) => i32(o) / i32(o + 4));
      else out[tag] = each(1, (o) => view.getUint8(tiff + o));
    }
    return out;
  };
  const image = ifd(u32(4));
  return {
    image,
    photo: image[0x8769] ? ifd(image[0x8769][0] as number) : {},
    gps: image[0x8825] ? ifd(image[0x8825][0] as number) : null,
  };
}

const decimal = ([d, m, s]: Values) => Number(d) + Number(m) / 60 + Number(s) / 3600;

export function pickerExif(jpeg: Uint8Array): Record<string, unknown> {
  const { image, photo, gps } = readExif(jpeg)!;
  return {
    Make: image[0x10f][0],
    Model: image[0x110][0],
    Orientation: image[0x112][0],
    DateTimeOriginal: photo[0x9003][0],
    OffsetTimeOriginal: photo[0x9011][0],
    ExposureTime: photo[0x829a][0],
    ISOSpeedRatings: photo[0x8827],
    PixelXDimension: 4032,
    ...(gps && {
      GPSLatitudeRef: gps[1][0],
      GPSLatitude: decimal(gps[2]),
      GPSLongitudeRef: gps[3][0],
      GPSLongitude: decimal(gps[4]),
      GPSAltitudeRef: gps[5][0],
      GPSAltitude: gps[6][0],
      GPSTimeStamp: gps[7].map((n) => String(n).padStart(2, '0')).join(':'),
      GPSDateStamp: gps[0x1d][0],
    }),
  };
}
