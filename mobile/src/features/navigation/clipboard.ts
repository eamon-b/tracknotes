/**
 * Copy text to the clipboard, if this build has the clipboard module.
 *
 * `expo-clipboard` is native code: a development build made before it was
 * added has no such module, and loading it there throws. It is required on
 * the tap, inside the try (an import at the top of the file would throw as the
 * map loads), and a build without it answers false, so the caller can fall
 * back to the share sheet (which has its own Copy) rather than crash.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
    const Clipboard = require('expo-clipboard') as typeof import('expo-clipboard');
    await Clipboard.setStringAsync(text);
    return true;
  } catch {
    return false;
  }
}
