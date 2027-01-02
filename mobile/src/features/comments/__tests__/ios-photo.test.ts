/** What an iPhone photo is when it reaches the upload: its type, size and location. */

import { prepareIosPhoto } from '../ios-photo';
import { MAX_PHOTO_BYTES } from '../photo-upload';
import { SOUTH_EAST, STRIPPED } from './fixtures/jpegs';
import { pickerExif, readExif } from './fixtures/read-exif';

const mockFiles = new Map<string, Uint8Array>();
/** The size of the JPEG the mocked re-encode makes at each longest side. */
let mockSizes: Record<number, number> = {};
const mockSides: number[] = [];
const mockRelease = jest.fn();
let mockWriteFails = false;

jest.mock('expo-file-system', () => ({
  File: class {
    uri: string;
    constructor(path: string) {
      this.uri = path;
    }
    async bytes() {
      return mockFiles.get(this.uri)!;
    }
    async write(content: Uint8Array) {
      if (mockWriteFails) {
        mockFiles.set(this.uri, content.subarray(0, 10)); // what a full disk leaves
        throw new Error('no space left');
      }
      mockFiles.set(this.uri, content);
    }
  },
}));

jest.mock('expo-image-manipulator', () => ({
  SaveFormat: { JPEG: 'jpeg' },
  ImageManipulator: {
    manipulate: (_uri: string, { maxWidth }: { maxWidth: number }) => ({
      release: mockRelease,
      renderAsync: async () => ({
        release: mockRelease,
        saveAsync: async () => {
          mockSides.push(maxWidth);
          const uri = `file:///cache/ImageManipulator/${maxWidth}.jpg`;
          mockFiles.set(uri, mockJpeg(mockSizes[maxWidth] ?? 0));
          return { uri };
        },
      }),
    }),
  },
}));

const bytes = (base64: string) => Uint8Array.from(Buffer.from(base64, 'base64'));
/** A real JPEG, padded after its end to at least `size` bytes. */
function mockJpeg(size: number): Uint8Array {
  const jpeg = bytes(STRIPPED);
  const out = new Uint8Array(Math.max(size, jpeg.length));
  out.set(jpeg);
  return out;
}

const PICKED = 'file:///cache/ImagePicker/a.jpg';
const exif = pickerExif(bytes(SOUTH_EAST));

beforeEach(() => {
  mockFiles.clear();
  mockSizes = {};
  mockWriteFails = false;
  mockSides.length = 0;
  mockRelease.mockClear();
});

it('puts the location into a copy, and leaves the picked file alone', async () => {
  const picked = mockJpeg(0);
  mockFiles.set(PICKED, picked);
  const photo = (await prepareIosPhoto({ uri: PICKED, exif }))!;
  expect(photo).toEqual({
    uri: 'file:///cache/ImagePicker/a-tagged.jpg',
    contentType: 'image/jpeg',
  });
  expect(readExif(mockFiles.get(photo.uri)!)!.gps![1]).toEqual(['S']);
  expect(mockFiles.get(PICKED)).toBe(picked);
  expect(mockSides).toEqual([]);
});

it('sends the photo without its tags when they cannot be written', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const picked = mockJpeg(0);
  const sent = { uri: PICKED, contentType: 'image/jpeg' };
  mockFiles.set(PICKED, picked);

  mockWriteFails = true;
  expect(await prepareIosPhoto({ uri: PICKED, exif })).toEqual(sent);

  mockWriteFails = false;
  const unreadable = {
    get Make() {
      throw new Error('bad tag');
    },
  };
  expect(await prepareIosPhoto({ uri: PICKED, exif: unreadable })).toEqual(sent);

  expect(mockFiles.get(PICKED)).toBe(picked);
  expect(warn).toHaveBeenCalledTimes(2);
  warn.mockRestore();
});

it('shrinks a photo over the server’s limit until it fits, and keeps its location', async () => {
  mockFiles.set(PICKED, mockJpeg(MAX_PHOTO_BYTES * 3));
  // The first is under the limit, but not once its EXIF data is in.
  mockSizes = { 4096: MAX_PHOTO_BYTES - 10 };
  const photo = (await prepareIosPhoto({ uri: PICKED, exif }))!;
  expect(mockSides).toEqual([4096, 3072]);
  const sent = mockFiles.get(photo.uri)!;
  expect(sent.length).toBeLessThanOrEqual(MAX_PHOTO_BYTES);
  expect(readExif(sent)!.gps![1]).toEqual(['S']);
  expect(mockRelease).toHaveBeenCalledTimes(4);
});

it('makes a JPEG of a file that is not one, whatever the picker calls it', async () => {
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0]);
  mockFiles.set(PICKED, png);
  const photo = (await prepareIosPhoto({ uri: PICKED, mimeType: 'image/jpeg' }))!;
  expect(photo.contentType).toBe('image/jpeg');
  expect([...mockFiles.get(photo.uri)!.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
});

it('sends a WebP as it is', async () => {
  const webp = Uint8Array.from(Buffer.from('RIFF\0\0\0\0WEBPVP8 '));
  mockFiles.set(PICKED, webp);
  expect(await prepareIosPhoto({ uri: PICKED, exif })).toEqual({
    uri: PICKED,
    contentType: 'image/webp',
  });
  expect(mockFiles.get(PICKED)).toBe(webp);
});

it('refuses a photo it cannot make fit, rather than queue one the server will not take', async () => {
  mockFiles.set(PICKED, mockJpeg(MAX_PHOTO_BYTES * 3));
  mockSizes = { 4096: MAX_PHOTO_BYTES, 3072: MAX_PHOTO_BYTES, 2048: MAX_PHOTO_BYTES };
  await expect(prepareIosPhoto({ uri: PICKED, exif })).rejects.toThrow('too large');
});

it('has nothing to prepare without a file', async () => {
  expect(await prepareIosPhoto(undefined)).toBeNull();
});
