/**
 * Text for an XML document a writer builds by hand (`plan-export`'s plan GPX,
 * `watch-gpx`'s watch GPX): the one place that decides what XML 1.0 can carry.
 *
 * RN-safe: no DOM, no Node.
 */

import { escapeXml } from './gpx-parser';

/**
 * Whether a character (one code point) may appear in an XML 1.0 document. A
 * lone surrogate comes out of `for…of` as a single unit and is refused too.
 */
function isXmlChar(char: string): boolean {
  const code = char.codePointAt(0) ?? 0;
  if (code === 0x9 || code === 0xa || code === 0xd) return true;
  if (code < 0x20) return false;
  if (code >= 0xd800 && code <= 0xdfff) return false;
  return code !== 0xfffe && code !== 0xffff;
}

/**
 * Text for an XML element or attribute: stripped of what XML cannot carry,
 * then escaped by `gpx-parser`'s `escapeXml`.
 */
export function xmlText(value: unknown): string {
  if (value == null) return '';
  let clean = '';
  for (const char of String(value)) if (isXmlChar(char)) clean += char;
  return escapeXml(clean);
}
