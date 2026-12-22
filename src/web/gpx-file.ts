/**
 * What the upload page does around `importGpx` with the file itself: turn its
 * bytes into text in the encoding it was written in, and say in plain words
 * why a file could not be read. Pure, so it is tested without the page.
 */

/** The encoding named in the XML declaration, or null. */
function declaredEncoding(bytes: Uint8Array): string | null {
  // The declaration is ASCII in every encoding that reaches here (UTF-16 has
  // its byte-order mark and is dealt with first).
  const head = new TextDecoder('windows-1252').decode(bytes.subarray(0, 200));
  return /^\s*<\?xml[^>]*?\sencoding\s*=\s*["']([A-Za-z0-9._:-]+)["']/.exec(head)?.[1] ?? null;
}

/**
 * Decode a GPX file. Valid UTF-8 is always read as UTF-8, whatever the file
 * claims, exactly as `File.text()` would: the trail's id is a hash of this
 * text, so a file already imported must keep decoding to the same string.
 * Only bytes that are not UTF-8 are read in the declared encoding (older
 * desktop tools write ISO-8859-1), instead of losing every accent to "�".
 */
export function decodeGpxBytes(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not UTF-8: fall through to what the file says it is.
  }
  const encoding = declaredEncoding(bytes);
  if (encoding) {
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      // An encoding this browser does not know.
    }
  }
  return new TextDecoder().decode(bytes);
}

const EXPORT_AS_GPX = 'Export the route as GPX from the app or site it came from, and choose that file.';

/**
 * A sentence for a file `importGpx` refused. Called only after it threw, so
 * nothing here can turn away a file that would have imported.
 */
export function explainImportError(text: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const start = text.slice(0, 2000).trimStart();

  if (start === '') return 'This file is empty. Try exporting or downloading it again.';
  if (start.startsWith('{') || start.startsWith('[')) {
    return /"format"\s*:\s*"tracknotes-trail"/.test(start)
      ? 'This is a Tracknotes export, which opens in the Tracknotes app on your phone. To import the trail here, choose the original GPX file.'
      : `This is a JSON file, not a GPX. ${EXPORT_AS_GPX}`;
  }
  if (start.startsWith('PK')) {
    return 'This is a zipped file (a .zip or .kmz), not a GPX. If there is a .gpx inside, unzip it and choose that; otherwise export the route as GPX.';
  }
  if (text.slice(0, 16).includes('.FIT'))
    return `This is a FIT file from a watch or bike computer, not a GPX. ${EXPORT_AS_GPX}`;
  if (/<kml[\s>]/i.test(start)) return `This is a KML file, not a GPX. ${EXPORT_AS_GPX}`;
  if (/<TrainingCenterDatabase[\s>]/i.test(start)) return `This is a TCX file, not a GPX. ${EXPORT_AS_GPX}`;
  if (/^<!doctype html|^<html[\s>]/i.test(start)) {
    return 'This is a web page, not a GPX. The download may have needed you to sign in: open the site, sign in and download the file again.';
  }
  if (!/<(?:\w+:)?gpx[\s>]/i.test(start) && !start.startsWith('<')) return `This is not a GPX file. ${EXPORT_AS_GPX}`;
  if (message.startsWith('Invalid GPX XML')) {
    const at = /line (\d+) at column (\d+)/.exec(message);
    return `This GPX file is damaged or cut short${at ? ` (at line ${at[1]}, column ${at[2]})` : ''}. Try exporting or downloading it again.`;
  }
  if (message === 'GPX file contains no track or route points' && /<(?:\w+:)?wpt[\s>]/i.test(text)) {
    return 'This GPX has waypoints but no track or route, so there is no line to follow. Export it again with the track or route included.';
  }
  return message;
}
