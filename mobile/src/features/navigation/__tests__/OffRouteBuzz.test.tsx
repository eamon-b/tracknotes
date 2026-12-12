/**
 * The off-route buzz in place: off until the hiker turns it on, then once on
 * the way out, only in the foreground, and not at all when turned off again.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { AppState } from 'react-native';
import * as Haptics from 'expo-haptics';
import { OffRouteBuzz } from '../off-route-buzz';
import { useNavPrefsStore } from '../nav-prefs-store';

let mockOffTrail: number | null = null;
jest.mock('../../guide/GuidePositionContext', () => ({
  useGuidePositionContext: () => ({ offTrailMeters: mockOffTrail }),
}));

const buzz = Haptics.notificationAsync as jest.Mock;

function at(tree: ReactTestRenderer, metres: number | null) {
  mockOffTrail = metres;
  act(() => tree.update(<OffRouteBuzz />));
}

describe('OffRouteBuzz', () => {
  let tree: ReactTestRenderer;
  beforeEach(() => {
    buzz.mockReset();
    buzz.mockResolvedValue(undefined);
    useNavPrefsStore.getState().reset();
    mockOffTrail = 10;
    Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
  });

  function mount() {
    act(() => {
      tree = TestRenderer.create(<OffRouteBuzz />);
    });
  }

  it('stays still by default: the hiker has to turn it on', () => {
    mount();
    at(tree, 500);
    expect(buzz).not.toHaveBeenCalled();
  });

  describe('once turned on', () => {
    beforeEach(() => {
      act(() => {
        useNavPrefsStore.getState().setOffRouteBuzzOn(true);
      });
      mount();
    });

    it('buzzes once when the hiker strays past their distance', () => {
      at(tree, 150);
      at(tree, 180);
      expect(buzz).toHaveBeenCalledTimes(1);
      expect(buzz).toHaveBeenCalledWith(Haptics.NotificationFeedbackType.Warning);
      at(tree, 20);
      at(tree, 130);
      expect(buzz).toHaveBeenCalledTimes(2);
    });

    it('stays still in the background', () => {
      Object.defineProperty(AppState, 'currentState', { value: 'background', configurable: true });
      at(tree, 500);
      expect(buzz).not.toHaveBeenCalled();
    });

    it('stays still when switched off', () => {
      act(() => {
        useNavPrefsStore.getState().setOffRouteBuzzOn(false);
      });
      at(tree, 500);
      expect(buzz).not.toHaveBeenCalled();
    });
  });
});
