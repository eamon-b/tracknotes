/**
 * Where a comment's photo waits for signal.
 *
 * The picker and the camera leave their JPEG in the app's cache folder, which
 * the OS may empty whenever the phone runs short of space. A photo attached
 * offline can wait days for its upload, so it is copied into the document
 * folder when the comment is posted, and the copy is removed once the photo is
 * on the server or its comment is deleted.
 *
 * iOS moves the app's container on an update, so a stored absolute URI can go
 * stale while the file is still there: `keptPhotoUri` finds it again by name.
 */

import { Directory, File, Paths } from 'expo-file-system';
import { uuidv4 } from '../../api/uuid';

const FOLDER = 'outbox-photos';

function photoDir(): Directory {
  return new Directory(Paths.document, FOLDER);
}

/** The file's name when `uri` is one of our copies, else null. */
function keptName(uri: string): string | null {
  return new RegExp(`/${FOLDER}/([\\w.-]+)$`).exec(uri)?.[1] ?? null;
}

/**
 * Copy a picked photo out of the cache and return the copy's URI. A copy that
 * fails (no space left) returns the original: a photo that may be cleared is
 * better than a comment that will not post.
 */
export async function keepPhoto(uri: string): Promise<string> {
  try {
    const dir = photoDir();
    dir.create({ intermediates: true, idempotent: true });
    const extension = /\.\w+$/.exec(uri)?.[0] ?? '.jpg';
    const copy = new File(dir, `${uuidv4()}${extension}`);
    await new File(uri).copy(copy);
    return copy.uri;
  } catch {
    return uri;
  }
}

/** Where a stored photo URI is now; any URI that is not one of our copies is returned as is. */
export function keptPhotoUri(uri: string): string {
  const name = keptName(uri);
  return name ? new File(photoDir(), name).uri : uri;
}

/** Remove one of our copies. Never touches another file, and never throws. */
export function discardPhoto(uri: string): void {
  const name = keptName(uri);
  if (!name) return;
  try {
    const file = new File(photoDir(), name);
    if (file.exists) file.delete();
  } catch {
    // Wasted space at worst; the comment itself is settled.
  }
}

/** Remove every copy (the account and its whole outbox are gone). */
export function deleteKeptPhotos(): void {
  const dir = photoDir();
  if (dir.exists) dir.delete();
}

/** Whether a picked photo's file is still there (a draft's may have been cleared from the cache). */
export function photoExists(uri: string): boolean {
  try {
    return new File(uri).exists;
  } catch {
    return true;
  }
}
