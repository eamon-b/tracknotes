import fs from 'fs';
import path from 'path';
import React from 'react';
import { Platform, Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { StatusBar } from 'expo-status-bar';
import { Modal } from '../Modal';

const os = Platform.OS;
afterEach(() => {
  Platform.OS = os;
});

function statusBars(platform: 'android' | 'ios', visible: boolean) {
  Platform.OS = platform;
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <Modal visible={visible} transparent>
        <Text>sheet</Text>
      </Modal>,
    );
  });
  const bars = tree.root.findAllByType(StatusBar).map((bar) => bar.props.style);
  const texts = tree.root.findAllByType(Text).length;
  act(() => tree.unmount());
  return { bars, texts };
}

it('has light status bar icons over the scrim on Android, while it is open', () => {
  expect(statusBars('android', true)).toEqual({ bars: ['light'], texts: 1 });
  expect(statusBars('android', false)).toEqual({ bars: [], texts: 0 });
});

it('leaves the status bar alone on iOS', () => {
  expect(statusBars('ios', true)).toEqual({ bars: [], texts: 1 });
});

// React Native's own would take the header's icons, unreadable once dimmed.
it('is the only Modal the app uses', () => {
  const root = path.join(__dirname, '../../..');
  const users = ['src', 'app'].flatMap((dir) =>
    (fs.readdirSync(path.join(root, dir), { recursive: true }) as string[])
      .filter((file) => file.endsWith('.tsx') && !file.includes('__tests__'))
      .map((file) => path.join(dir, file))
      .filter((file) =>
        /import \{[^}]*\bModal\b[^}]*\} from 'react-native'/.test(
          fs.readFileSync(path.join(root, file), 'utf8'),
        ),
      ),
  );
  expect(users).toEqual([path.join('src', 'navigation', 'Modal.tsx')]);
});
