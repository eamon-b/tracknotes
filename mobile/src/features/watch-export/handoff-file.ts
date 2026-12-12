/**
 * The file half of the watch export's hand-off: the files of one export are
 * written to their own cache folder, emptied before each export, and each
 * file's URI goes to an action in `handoff.ts`.
 *
 * Kept apart from the actions so account deletion can clear the folder without
 * pulling in `expo-sharing`, the `watch-handoff` native module or the export writers: a
 * plan day's file names the plan's stops, and synced plans go with the account
 * (`account-deletion.ts`), as the plan export file does (`plan-export-file.ts`).
 */

import { Directory, File, Paths } from 'expo-file-system';
import type { WatchFormat } from '@lib/watch-export';

export interface HandoffFileInput {
  fileName: string;
  /** GPX text or FIT bytes. */
  contents: string | Uint8Array;
  format: WatchFormat;
}

/** Cache folder holding the latest watch export's files (and nothing else). */
function handoffDir(): Directory {
  return new Directory(Paths.cache, 'watch-export');
}

/**
 * Write the files of one export, replacing any earlier export; returns them in
 * the order given.
 *
 * A range cut by a route break is several files, and all of them are written
 * before any is handed over, so an app still reading the first is not left
 * with a deleted file when the second is sent.
 *
 * A name's extension is what iOS reads the type from, and what a receiving
 * app's path filter and most Android receivers match, so it is checked here.
 * Synchronous on purpose: a sheet must not open on a file still being written
 * (the rule in `plan-export-file.ts`).
 */
export function writeHandoffFiles(inputs: readonly HandoffFileInput[]): File[] {
  const seen = new Set<string>();
  for (const { fileName, format } of inputs) {
    const extension = `.${format}`;
    if (!fileName.toLowerCase().endsWith(extension)) {
      throw new Error(`A ${format} hand-off file must be named *${extension}, got "${fileName}"`);
    }
    if (seen.has(fileName.toLowerCase())) {
      throw new Error(`Two hand-off files are both named "${fileName}"`);
    }
    seen.add(fileName.toLowerCase());
  }
  const dir = handoffDir();
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true, idempotent: true });
  return inputs.map(({ fileName, contents }) => {
    const file = new File(dir, fileName);
    file.writeSync(contents);
    return file;
  });
}

/** Remove the last watch export's files, if any are still in the cache. */
export function deleteHandoffFiles(): void {
  const dir = handoffDir();
  if (dir.exists) dir.delete();
}
