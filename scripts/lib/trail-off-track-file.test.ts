import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OFF_TRACK_FILENAME, readTrailOffTrackFile } from './trail-off-track-file';

const DATA_DIR = path.resolve(__dirname, '../../data/trails');

describe('readTrailOffTrackFile', () => {
  it('reads nothing from a trail without the file', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'off-track-'));
    expect(readTrailOffTrackFile(dir)).toEqual([]);
  });

  it('names the file when it is not JSON', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'off-track-'));
    fs.writeFileSync(path.join(dir, OFF_TRACK_FILENAME), '{ nope');
    expect(() => readTrailOffTrackFile(dir)).toThrow(OFF_TRACK_FILENAME);
  });

  it('parses every committed file, each section with a source', () => {
    for (const trail of fs.readdirSync(DATA_DIR)) {
      const dir = path.join(DATA_DIR, trail);
      if (!fs.existsSync(path.join(dir, OFF_TRACK_FILENAME))) continue;
      const sections = readTrailOffTrackFile(dir);
      expect(sections.length, trail).toBeGreaterThan(0);
      for (const section of sections) expect(section.source, trail).toBeTruthy();
    }
  });

  it('has no file for Te Araroa, which is curated upstream', () => {
    expect(fs.existsSync(path.join(DATA_DIR, 'te_araroa', OFF_TRACK_FILENAME))).toBe(false);
  });
});
