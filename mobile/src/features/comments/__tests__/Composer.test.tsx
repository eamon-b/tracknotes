/**
 * Composer failure surface.
 *
 * Posting is offline-first, so the one thing that can genuinely fail is
 * registering the device on a first post. Before the fix that rejection was
 * swallowed by a try/finally with no catch: the name prompt closed, nothing was
 * queued, and the user got no feedback at all. These tests pin the replacement
 * behaviour — visible error, draft preserved, no unhandled rejection.
 */

import React from 'react';
import { Platform, Text, TextInput } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { openURL } from 'expo-linking';
import { PRIVACY_POLICY_URL, TERMS_URL } from '@lib/contribution-licence';
import { prepareIosPhoto } from '../ios-photo';
import { Composer, PHOTO_FAILED_MESSAGE, POST_FAILED_MESSAGE } from '../Composer';
import { PRIVACY_OPEN_FAILED_MESSAGE, TERMS_OPEN_FAILED_MESSAGE } from '../ContributionLicence';

const mockOpenURL = openURL as jest.Mock;
import { NETWORK_ERROR_MESSAGE } from '../../../api/error-message';
import { useCommentDraftsStore } from '../comment-drafts-store';
import { NetworkError } from '../../../api/client';
import { KeyboardAvoidingModalContent } from '../../../navigation/KeyboardAwareScrollView';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

jest.mock('expo-image', () => ({ Image: 'Image' }));

jest.mock('expo-linking', () => ({ openURL: jest.fn(() => Promise.resolve(true)) }));

jest.mock('expo-image-picker', () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' },
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ granted: false })),
}));

jest.mock('../ios-photo', () => ({
  prepareIosPhoto: jest.fn(async (asset: { uri: string }) => ({
    uri: asset.uri,
    contentType: 'image/jpeg',
  })),
}));

function mount(props: {
  registered: boolean;
  onSubmit: (args: unknown) => Promise<void>;
  waypointType?: string;
}): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <Composer
        draftKey="aawt/w_1"
        waypointType={props.waypointType ?? 'hut'}
        registered={props.registered}
        onSubmit={props.onSubmit as never}
      />,
    );
  });
  return tree;
}

/** All rendered text, flattened, so copy assertions don't depend on structure. */
function renderedText(r: ReactTestRenderer): string {
  return (
    r.root
      .findAllByType(Text)
      // A nested <Text> (the licence line's link) is an element child; it is
      // visited on its own, so keep only the plain parts here.
      .map((n) =>
        JSON.stringify(
          ([] as unknown[])
            .concat(n.props.children)
            .filter((c) => typeof c !== 'object' || c === null),
        ),
      )
      .join(' ')
  );
}

function press(r: ReactTestRenderer, accessibilityLabel: string) {
  const target = r.root.findAll(
    (n) =>
      n.props?.accessibilityLabel === accessibilityLabel && typeof n.props?.onPress === 'function',
  )[0];
  act(() => {
    (target.props.onPress as () => void)();
  });
}

/** Fire a press and let the submit promise chain settle. */
async function pressAsync(r: ReactTestRenderer, accessibilityLabel: string) {
  press(r, accessibilityLabel);
  await act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
}

function setInput(r: ReactTestRenderer, index: number, text: string) {
  const input = r.root.findAllByType(TextInput)[index];
  act(() => {
    (input.props.onChangeText as (t: string) => void)(text);
  });
}

/** The draft note input's current value (the name prompt's input is index 1). */
function inputValue(r: ReactTestRenderer, index = 0): string {
  return r.root.findAllByType(TextInput)[index].props.value as string;
}

beforeEach(() => useCommentDraftsStore.setState({ drafts: {} }));

describe('Composer', () => {
  it('says what a post is released under, naming a photo only when one is attached', () => {
    const r = mount({ registered: true, onSubmit: jest.fn() });
    const text = renderedText(r);
    expect(text).toContain('public domain (CC0)');
    expect(text).toContain('your comment into');
    expect(text).not.toContain('photo into');
  });

  it('makes each licence line one link, so a screen reader can open the terms and the policy', async () => {
    mockOpenURL.mockClear();
    const r = mount({ registered: true, onSubmit: jest.fn() });
    // Only the outer lines press: a nested pressable <Text> is one TalkBack
    // node with its parent, so a link inside it could never be reached.
    const links = r.root.findAllByType(Text).filter((n) => typeof n.props.onPress === 'function');
    expect(links).toHaveLength(2);
    expect(links.map((l) => l.props.accessibilityRole)).toEqual(['link', 'link']);
    for (const link of links) {
      await act(async () => {
        (link.props.onPress as () => void)();
        await new Promise((resolve) => setImmediate(resolve));
      });
    }
    expect(mockOpenURL.mock.calls).toEqual([[TERMS_URL], [PRIVACY_POLICY_URL]]);
    expect(renderedText(r)).toContain('says what is stored and who can see it.');
  });

  it('spells out the terms URL when the browser cannot open', async () => {
    mockOpenURL.mockRejectedValueOnce(new Error('no activity found'));
    const r = mount({ registered: true, onSubmit: jest.fn() });
    const link = r.root.findAll(
      (n) => n.props?.accessibilityRole === 'link' && typeof n.props?.onPress === 'function',
    )[0];
    await act(async () => {
      (link.props.onPress as () => void)();
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(renderedText(r)).toContain(TERMS_OPEN_FAILED_MESSAGE);
  });

  it('spells out the privacy policy URL when the browser cannot open', async () => {
    mockOpenURL.mockRejectedValueOnce(new Error('no activity found'));
    const r = mount({ registered: true, onSubmit: jest.fn() });
    const link = r.root
      .findAllByType(Text)
      .find(
        (n) => n.props.accessibilityHint === 'Opens the Tracknotes privacy policy in your browser',
      )!;
    await act(async () => {
      (link.props.onPress as () => void)();
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(renderedText(r)).toContain(PRIVACY_OPEN_FAILED_MESSAGE);
    expect(renderedText(r)).not.toContain(TERMS_OPEN_FAILED_MESSAGE);
  });

  it('surfaces a network failure inline and keeps the draft', async () => {
    const onSubmit = jest.fn().mockRejectedValue(new NetworkError('POST /v1/devices failed'));
    const r = mount({ registered: true, onSubmit, waypointType: 'water' });

    setInput(r, 0, 'Tank is full');
    await pressAsync(r, 'Post comment');

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(renderedText(r)).toContain(NETWORK_ERROR_MESSAGE);
    // Draft survives so retrying is one tap.
    expect(inputValue(r)).toBe('Tank is full');
  });

  it('uses fallback copy for an unrecognised failure', async () => {
    const onSubmit = jest.fn().mockRejectedValue(new Error('boom'));
    const r = mount({ registered: true, onSubmit });

    setInput(r, 0, 'Hut is dry');
    await pressAsync(r, 'Post comment');

    expect(renderedText(r)).toContain(POST_FAILED_MESSAGE);
  });

  it('clears the error and the draft on a successful post', async () => {
    const onSubmit = jest
      .fn()
      .mockRejectedValueOnce(new NetworkError('offline'))
      .mockResolvedValueOnce(undefined);
    const r = mount({ registered: true, onSubmit });

    setInput(r, 0, 'Hut is dry');
    await pressAsync(r, 'Post comment');
    expect(renderedText(r)).toContain(NETWORK_ERROR_MESSAGE);

    await pressAsync(r, 'Post comment');

    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(renderedText(r)).not.toContain(NETWORK_ERROR_MESSAGE);
    expect(inputValue(r)).toBe('');
  });

  it('clears a stale error as soon as the user edits the draft', async () => {
    const onSubmit = jest.fn().mockRejectedValue(new NetworkError('offline'));
    const r = mount({ registered: true, onSubmit });

    setInput(r, 0, 'Hut is dry');
    await pressAsync(r, 'Post comment');
    expect(renderedText(r)).toContain(NETWORK_ERROR_MESSAGE);

    setInput(r, 0, 'Hut is dry and cold');
    expect(renderedText(r)).not.toContain(NETWORK_ERROR_MESSAGE);
  });

  it('asks iOS for a JPEG rather than the HEIC a phone photo is', async () => {
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({ canceled: true });
    const r = mount({ registered: true, onSubmit: jest.fn() });

    await pressAsync(r, 'Add photo from library');

    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(
      expect.objectContaining({ preferredAssetRepresentationMode: 'compatible' }),
    );
  });

  it('asks iOS for the photo’s metadata, and hands it on to go back into the file', async () => {
    const asset = { uri: 'file:///pic.jpg', exif: { GPSLatitudeRef: 'S' } };
    const picked = { canceled: false, assets: [asset] };
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue(picked);
    (ImagePicker.launchCameraAsync as jest.Mock).mockResolvedValue(picked);
    (ImagePicker.requestCameraPermissionsAsync as jest.Mock).mockResolvedValueOnce({
      granted: true,
    });
    for (const [button, launch] of [
      ['Add photo from library', ImagePicker.launchImageLibraryAsync],
      ['Take a photo', ImagePicker.launchCameraAsync],
    ] as const) {
      (prepareIosPhoto as jest.Mock).mockClear();
      const r = mount({ registered: true, onSubmit: jest.fn() });
      await pressAsync(r, button);
      expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ exif: true }));
      expect(prepareIosPhoto).toHaveBeenCalledWith(asset);
      press(r, 'Remove photo');
    }
  });

  it.each([
    ['ready', (done: (p: unknown) => void) => done({ uri: 'file:///pic.jpg' }), true],
    ['refused', (_: unknown, fail: (e: Error) => void) => fail(new Error('too large')), false],
  ])('holds Post while a photo is prepared, until it is %s', async (_, settle, attached) => {
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///pic.jpg' }],
    });
    let finish!: () => void;
    (prepareIosPhoto as jest.Mock).mockReturnValueOnce(
      new Promise((resolve, reject) => (finish = () => settle(resolve, reject))),
    );
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const r = mount({ registered: true, onSubmit });
    setInput(r, 0, 'Bridge out');
    await pressAsync(r, 'Add photo from library');
    const post = () => r.root.findAll((n) => n.props?.accessibilityLabel === 'Post comment')[0];

    expect(renderedText(r)).toContain('Preparing your photo…');
    expect(post().props.disabled).toBe(true);
    await pressAsync(r, 'Post comment');
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => {
      finish();
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(renderedText(r)).not.toContain('Preparing your photo…');
    expect(post().props.disabled).toBe(false);
    await pressAsync(r, 'Post comment');
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ photo: attached ? { uri: 'file:///pic.jpg' } : null }),
    );
  });

  it('leaves Android’s photo as its own picker made it', async () => {
    const os = jest.replaceProperty(Platform, 'OS', 'android');
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///pic.webp', mimeType: 'image/webp' }],
    });
    (prepareIosPhoto as jest.Mock).mockClear();
    const onSubmit = jest.fn().mockResolvedValue(undefined);
    const r = mount({ registered: true, onSubmit });
    await pressAsync(r, 'Add photo from library');
    setInput(r, 0, 'Bridge out');
    await pressAsync(r, 'Post comment');
    os.restore();

    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({ exif: false, quality: 0.7, allowsMultipleSelection: false }),
    );
    // Another chooser altogether: the location request is made only to the system photo picker.
    expect(
      (ImagePicker.launchImageLibraryAsync as jest.Mock).mock.lastCall[0].legacy,
    ).toBeUndefined();
    expect(prepareIosPhoto).not.toHaveBeenCalled();
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ photo: { uri: 'file:///pic.webp', contentType: 'image/webp' } }),
    );
  });

  it('reports a picker failure instead of leaving a rejected promise', async () => {
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockRejectedValue(
      new Error('picker exploded'),
    );
    const r = mount({ registered: true, onSubmit: jest.fn() });

    await pressAsync(r, 'Add photo from library');

    expect(renderedText(r)).toContain(PHOTO_FAILED_MESSAGE);
  });

  it('does not submit an empty draft', () => {
    const onSubmit = jest.fn();
    const r = mount({ registered: true, onSubmit });

    press(r, 'Post comment');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  describe('an unposted draft', () => {
    afterEach(() => jest.restoreAllMocks());

    it('is still there when the hiker comes back to the place, and says it is a draft', () => {
      const first = mount({ registered: true, onSubmit: jest.fn(), waypointType: 'creek' });
      setInput(first, 0, 'Pipe drips, 1 L in 4 min');
      press(first, 'Water report: Low');
      expect(renderedText(first)).not.toContain('Unsent draft');
      act(() => first.unmount());

      const second = mount({ registered: true, onSubmit: jest.fn(), waypointType: 'creek' });
      expect(inputValue(second)).toBe('Pipe drips, 1 L in 4 min');
      expect(renderedText(second)).toContain('Unsent draft · just now');
      press(second, 'Discard draft');
      expect(inputValue(second)).toBe('');
      expect(renderedText(second)).not.toContain('Unsent draft');
    });

    it('is written to storage, for an app that is ended in the background', () => {
      const setItem = AsyncStorage.setItem as jest.Mock;
      setItem.mockClear();
      const r = mount({ registered: true, onSubmit: jest.fn() });
      setInput(r, 0, 'Hut is full');
      const [name, json] = setItem.mock.calls.at(-1) as [string, string];
      expect(name).toBe('comment-drafts');
      expect(JSON.parse(json).state.drafts['aawt/w_1'].text).toBe('Hut is full');
    });

    it('posts its water report as of when it was chosen, not when it was sent', async () => {
      jest.useFakeTimers({
        now: Date.parse('2026-10-01T05:00:00.000Z'),
        doNotFake: ['setImmediate'],
      });
      const onSubmit = jest.fn().mockResolvedValue(undefined);
      const r = mount({ registered: true, onSubmit, waypointType: 'creek' });
      press(r, 'Water report: Flowing');
      jest.setSystemTime(Date.parse('2026-10-05T05:00:00.000Z'));
      await pressAsync(r, 'Post comment');
      jest.useRealTimers();
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ observedAt: '2026-10-01T05:00:00.000Z' }),
      );
      expect(useCommentDraftsStore.getState().drafts).toEqual({});
    });

    it('keeps what was typed before storage answered, and other places’ drafts', () => {
      const { merge } = useCommentDraftsStore.persist.getOptions();
      const draft = (text: string) => ({
        text,
        waterStatus: null,
        waterStatusAt: null,
        photo: null,
        savedAt: '2026-10-01T00:00:00.000Z',
      });
      const merged = merge!(
        { drafts: { a: draft('old'), b: draft('other') } },
        { ...useCommentDraftsStore.getState(), drafts: { a: draft('typed') } },
      );
      expect(merged.drafts.a.text).toBe('typed');
      expect(merged.drafts.b.text).toBe('other');
    });
  });

  describe('what the server would refuse', () => {
    beforeEach(() => {
      (ImagePicker.launchImageLibraryAsync as jest.Mock).mockResolvedValue({
        canceled: false,
        assets: [{ uri: 'file:///pic.jpg', mimeType: 'image/jpeg' }],
      });
    });

    it('asks for words with a photo, and posts once there are some', async () => {
      const onSubmit = jest.fn().mockResolvedValue(undefined);
      const r = mount({ registered: true, onSubmit });
      await pressAsync(r, 'Add photo from library');
      expect(renderedText(r)).toContain('Add a few words to post this photo.');
      press(r, 'Post comment');
      expect(onSubmit).not.toHaveBeenCalled();

      setInput(r, 0, 'Bridge out');
      expect(renderedText(r)).not.toContain('Add a few words');
      await pressAsync(r, 'Post comment');
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });

    it('takes a photo with only a water report', async () => {
      const onSubmit = jest.fn().mockResolvedValue(undefined);
      const r = mount({ registered: true, onSubmit, waypointType: 'creek' });
      await pressAsync(r, 'Add photo from library');
      expect(renderedText(r)).toContain('Add a few words or a water report to post this photo.');
      press(r, 'Water report: Dry');
      await pressAsync(r, 'Post comment');
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ waterStatus: 'dry' }));
    });

    it('holds a comment to the server’s length, counting down near the end', () => {
      const r = mount({ registered: true, onSubmit: jest.fn() });
      expect(r.root.findAllByType(TextInput)[0].props.maxLength).toBe(2000);
      setInput(r, 0, 'x'.repeat(1000));
      expect(renderedText(r)).not.toContain('left');
      setInput(r, 0, 'x'.repeat(1950));
      expect(renderedText(r)).toContain('50 characters left');
    });
  });

  describe('first post (unregistered)', () => {
    it('prompts for a name, then reports registration failure without losing it', async () => {
      const onSubmit = jest
        .fn()
        .mockRejectedValueOnce(new NetworkError('POST /v1/devices failed'))
        .mockResolvedValueOnce(undefined);
      const r = mount({ registered: false, onSubmit });

      setInput(r, 0, 'First note');
      press(r, 'Post comment');
      // Nothing is submitted until a display name is entered.
      expect(onSubmit).not.toHaveBeenCalled();

      setInput(r, 1, '  Trail Ghost  ');
      await pressAsync(r, 'Save display name and post');

      expect(onSubmit).toHaveBeenCalledWith({
        text: 'First note',
        waterStatus: null,
        observedAt: null,
        photo: null,
        displayName: 'Trail Ghost',
      });
      expect(renderedText(r)).toContain(NETWORK_ERROR_MESSAGE);
      // Prompt stays open with the typed name so retry is one tap.
      expect(inputValue(r, 1)).toBe('  Trail Ghost  ');
      expect(inputValue(r, 0)).toBe('First note');

      await pressAsync(r, 'Retry posting comment');

      expect(onSubmit).toHaveBeenCalledTimes(2);
      expect(renderedText(r)).not.toContain(NETWORK_ERROR_MESSAGE);
      expect(inputValue(r, 0)).toBe('');
    });

    it('rejects an empty display name without calling onSubmit', () => {
      const onSubmit = jest.fn();
      const r = mount({ registered: false, onSubmit });

      setInput(r, 0, 'First note');
      press(r, 'Post comment');
      press(r, 'Save display name and post');

      expect(onSubmit).not.toHaveBeenCalled();
      expect(renderedText(r)).toContain('Enter a display name.');
    });

    it('keeps the name field above the keyboard', () => {
      // Edge-to-edge Android does not resize for the keyboard, so the dialog
      // has to avoid it itself, as ReportDialog and the route builder do.
      const r = mount({ registered: false, onSubmit: jest.fn() });
      setInput(r, 0, 'First note');
      press(r, 'Post comment');
      const nameField = r.root.findAllByType(TextInput)[1];
      const avoiding = r.root.findAllByType(KeyboardAvoidingModalContent);
      expect(avoiding).toHaveLength(1);
      expect(avoiding[0].findAllByType(TextInput)).toContain(nameField);
    });
  });
});
