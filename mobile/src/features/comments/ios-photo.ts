/**
 * Makes an iPhone photo ready to upload: a real JPEG (or WebP), within the
 * server's size, with the location and capture time the picked photo carried.
 *
 * The iOS picker re-encodes at our quality without any metadata, leaves a PNG
 * as a PNG, and never shrinks, so a 48-megapixel photo can pass the limit.
 * Android's picker copies what metadata it is given (its system photo picker
 * lets the person leave the location out) and does not come through here.
 */

import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { imageKind, withExif } from './photo-exif';
import {
  MAX_PHOTO_BYTES,
  PHOTO_QUALITY,
  type PickedAssetLike,
  type SelectedPhoto,
} from './photo-upload';

/** Room kept under the limit for the EXIF data, whose one segment holds 64 KB at most. */
const EXIF_ROOM = 64 * 1024;

/** Longest sides to try, in pixels, until the photo fits. */
const MAX_SIDES = [4096, 3072, 2048];

async function reencode(uri: string, maxSide: number): Promise<string> {
  const context = ImageManipulator.manipulate(uri, { maxWidth: maxSide, maxHeight: maxSide });
  const image = await context.renderAsync();
  try {
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: PHOTO_QUALITY });
    return saved.uri;
  } finally {
    // A decoded photo is tens of megabytes: not left for the garbage collector.
    image.release();
    context.release();
  }
}

/**
 * A copy of the photo at `uri` with its tags in, or `uri` itself when there are
 * none or they cannot be written: a photo without its location is better than
 * none. Always a new file, as a write that fails part way leaves a broken one.
 */
async function writeTagged(
  uri: string,
  bytes: Uint8Array,
  exif: PickedAssetLike['exif'],
): Promise<string> {
  try {
    const tagged = withExif(bytes, exif);
    if (tagged === bytes) return uri;
    const copy = new File(uri.replace(/(\.\w+)?$/, '-tagged.jpg'));
    await copy.write(tagged);
    return copy.uri;
  } catch (err) {
    console.warn('Could not keep the photo’s metadata', err);
    return uri;
  }
}

/** Null when the asset has no file. Throws when the photo cannot be made to fit. */
export async function prepareIosPhoto(
  asset: PickedAssetLike | null | undefined,
): Promise<SelectedPhoto | null> {
  const picked = asset?.uri;
  if (!picked) return null;
  let uri = picked;
  let bytes = await new File(uri).bytes();

  // Passed through by the picker as it was, its metadata included.
  if (imageKind(bytes) === 'webp' && bytes.length <= MAX_PHOTO_BYTES) {
    return { uri, contentType: 'image/webp' };
  }

  const fits = () => imageKind(bytes) === 'jpeg' && bytes.length <= MAX_PHOTO_BYTES - EXIF_ROOM;
  for (const side of MAX_SIDES) {
    if (fits()) break;
    uri = await reencode(picked, side);
    bytes = await new File(uri).bytes();
  }
  if (!fits()) throw new Error('The photo is too large to send');

  return { uri: await writeTagged(uri, bytes, asset.exif), contentType: 'image/jpeg' };
}
