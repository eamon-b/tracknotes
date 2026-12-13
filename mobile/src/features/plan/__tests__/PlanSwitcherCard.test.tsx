/**
 * The plan settings sheet's list of the trail's named plans (#400): it marks
 * the plan shown, opens another on a tap, and asks before a delete.
 */

import React from 'react';
import { Alert } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import {
  PlanSwitcherCard,
  deletePlanMessage,
  type PlanSwitcherCardProps,
} from '../PlanSwitcherCard';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const PLANS = [
  { id: 'a', label: 'Fast' },
  { id: 'b', label: 'Slow' },
];

function render(over: Partial<PlanSwitcherCardProps> = {}) {
  const props: PlanSwitcherCardProps = {
    plans: PLANS,
    activeId: 'a',
    canAdd: true,
    onSwitch: jest.fn(),
    onNew: jest.fn(),
    onDuplicate: jest.fn(),
    onDelete: jest.fn(),
    ...over,
  };
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<PlanSwitcherCard {...props} />);
  });
  return { tree, props };
}

function pressable(tree: ReactTestRenderer, label: string) {
  const [node] = tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  );
  if (!node) throw new Error(`nothing labelled ${label}`);
  return node;
}

function press(tree: ReactTestRenderer, label: string): void {
  const onPress = pressable(tree, label).props.onPress as () => void;
  act(() => {
    onPress();
  });
}

describe('PlanSwitcherCard', () => {
  it('marks the plan shown, and opens another on a tap', () => {
    const { tree, props } = render();
    expect(pressable(tree, 'Fast, the plan shown').props.disabled).toBe(true);
    press(tree, 'Open Slow');
    expect(props.onSwitch).toHaveBeenCalledWith('b');
  });

  it('makes and duplicates plans while there is room, and says when there is not', () => {
    const { tree, props } = render();
    press(tree, 'New plan');
    press(tree, 'Duplicate');
    expect(props.onNew).toHaveBeenCalledTimes(1);
    expect(props.onDuplicate).toHaveBeenCalledTimes(1);

    const full = render({ canAdd: false }).tree;
    expect(pressable(full, 'New plan').props.disabled).toBe(true);
    expect(pressable(full, 'Duplicate').props.disabled).toBe(true);
    expect(JSON.stringify(full.toJSON())).toContain('at most 20 plans');
  });

  it('asks before deleting, and deletes only once confirmed', () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const { tree, props } = render();

    press(tree, 'Delete');
    expect(props.onDelete).not.toHaveBeenCalled();
    const [title, message, buttons] = alert.mock.calls[0];
    expect(title).toBe('Delete this plan?');
    expect(message).toBe(deletePlanMessage('Fast', 1));
    act(() => (buttons as { text: string; onPress?: () => void }[])[1].onPress?.());
    expect(props.onDelete).toHaveBeenCalledTimes(1);
    alert.mockRestore();
  });

  it('offers only a new plan before the trail has any', () => {
    const { tree } = render({ plans: [], activeId: null });
    expect(pressable(tree, 'New plan').props.disabled).toBe(false);
    expect(pressable(tree, 'Duplicate').props.disabled).toBe(true);
    expect(pressable(tree, 'Delete').props.disabled).toBe(true);
  });

  it('words the delete of the last plan as such', () => {
    expect(deletePlanMessage('Fast', 0)).toMatch(/only plan/);
    expect(deletePlanMessage('Fast', 2)).not.toMatch(/only plan/);
  });

  it('says a never-synced trail’s plan goes from this phone only', () => {
    expect(deletePlanMessage('Fast', 1, true)).toBe('“Fast” goes from this phone.');
    expect(deletePlanMessage('Fast', 0, true)).not.toMatch(/synced/);
    expect(deletePlanMessage('Fast', 1)).toMatch(/synced/);
  });
});
