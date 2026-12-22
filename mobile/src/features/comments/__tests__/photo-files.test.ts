/** The queued photo's own copy: made outside the cache, found again, removed. */

import { deleteKeptPhotos, discardPhoto, keepPhoto, keptPhotoUri } from '../photo-files';

const mockFiles = new Set<string>();
let mockDocument = 'file:///app-1/Documents';
let mockCopyFails = false;

jest.mock('expo-file-system', () => {
  const join = (parts: (string | { uri: string })[]) =>
    parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/');
  class File {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    async copy(to: File) {
      if (mockCopyFails || !this.exists) throw new Error('copy failed');
      mockFiles.add(to.uri);
    }
    delete() {
      mockFiles.delete(this.uri);
    }
  }
  class Directory {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = join(parts);
    }
    get exists() {
      return [...mockFiles].some((f) => f.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const f of [...mockFiles]) if (f.startsWith(`${this.uri}/`)) mockFiles.delete(f);
    }
  }
  return {
    File,
    Directory,
    Paths: {
      get document() {
        return { uri: mockDocument };
      },
    },
  };
});

const PICKED = 'file:///cache/ImagePicker/a.webp';

beforeEach(() => {
  mockFiles.clear();
  mockFiles.add(PICKED);
  mockDocument = 'file:///app-1/Documents';
  mockCopyFails = false;
});

it('copies the photo out of the cache', async () => {
  const kept = await keepPhoto(PICKED);
  expect(kept).toMatch(/^file:\/\/\/app-1\/Documents\/outbox-photos\/[\w-]+\.webp$/);
  mockFiles.delete(PICKED); // the OS clears the cache
  expect(mockFiles.has(kept)).toBe(true);
});

it('falls back to the original when the copy fails', async () => {
  mockCopyFails = true;
  expect(await keepPhoto(PICKED)).toBe(PICKED);
});

it('finds the copy after iOS has moved the app’s folder', async () => {
  const kept = await keepPhoto(PICKED);
  mockDocument = 'file:///app-2/Documents';
  expect(keptPhotoUri(kept)).toBe(kept.replace('app-1', 'app-2'));
  expect(keptPhotoUri('https://cdn/a.jpg')).toBe('https://cdn/a.jpg');
  expect(keptPhotoUri(PICKED)).toBe(PICKED);
});

it('removes its own copy and nothing else', async () => {
  const kept = await keepPhoto(PICKED);
  discardPhoto(PICKED);
  expect(mockFiles.has(PICKED)).toBe(true);
  discardPhoto(kept);
  expect([...mockFiles]).toEqual([PICKED]);
});

it('removes every copy at once', async () => {
  await keepPhoto(PICKED);
  await keepPhoto(PICKED);
  deleteKeptPhotos();
  expect([...mockFiles]).toEqual([PICKED]);
});
