import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import type { TestInstance } from 'react-test-renderer';

function styleOf(node: TestInstance): ViewStyle {
  const { style } = node.props as { style?: unknown };
  const resolved = typeof style === 'function' ? style({ pressed: false }) : style;
  return StyleSheet.flatten(resolved as StyleProp<ViewStyle>) ?? {};
}

/**
 * Why a `Text` could lose words on a device, or null. Android can measure a
 * content-sized text a hair narrower than it draws it: the last word wraps to a
 * line the box has no height for, and the accessibility text still has it. So
 * its width must come from a fixed `width`, a `flex`, or stretching in a column
 * all the way up to one of those.
 */
export function wrapProblem(text: TestInstance): string | null {
  if (text.props.numberOfLines != null) return 'cut at numberOfLines';
  // Host nodes only: a component passes the same style to the host inside it.
  let node: TestInstance | null = text;
  while (node && typeof node.type !== 'string') node = node.children[0] as TestInstance;
  while (node) {
    const own = styleOf(node);
    if (typeof own.width === 'number' || own.flex === 1) return null;
    if (own.alignSelf && own.alignSelf !== 'stretch') return `alignSelf ${own.alignSelf}`;
    let parent: TestInstance | null = node.parent;
    while (parent && typeof parent.type !== 'string') parent = parent.parent;
    if (parent) {
      const box = styleOf(parent);
      if (box.flexDirection?.startsWith('row')) return 'sized to its text in a row';
      if (box.alignItems && box.alignItems !== 'stretch') return `alignItems ${box.alignItems}`;
    }
    node = parent;
  }
  return null;
}
