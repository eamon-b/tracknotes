/**
 * Scrolling the waypoint list to any of its rows, however far.
 *
 * Rows vary in height, so FlatList can only scroll to one it has measured, and
 * measuring means rendering every row on the way: fine for the next screenful,
 * seconds of work for the far end of a trail with a couple of thousand rows
 * (waypoints and OpenStreetMap places), which the profile strip is one tap
 * away from. So a row a long way past the measured ones is reached by a jump:
 * the list starts again from that row, and the rows above it are put back a
 * batch at a time as the hiker scrolls up to them.
 *
 * Every index in and out is into the whole of `rows`; which of them the list
 * currently holds stays in here.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { FlatList } from 'react-native';
import type { ListRow } from './list-rows';

/** Further past the measured rows than this is a jump rather than a scroll. */
export const JUMP_ROWS = 40;
/** Rows put back above a jump each time its top is reached. */
export const ROWS_ABOVE = 40;
/** Lets the rows an estimated scroll uncovered lay out before the retry. */
const RETRY_MS = 120;

interface Jump {
  id: number;
  /** The list the jump was made in; another one starts from its own top. */
  scope: string;
  key: string;
  /** How many rows above the target the list holds so far. */
  above: number;
}

export interface RowScroll {
  listRef: RefObject<FlatList<ListRow> | null>;
  /** The rows to hand the list, which start at the first of all or part-way in. */
  data: readonly ListRow[];
  /** Whether `data` starts at the first row, where the list's header belongs. */
  atTop: boolean;
  scrollToRow: (index: number, viewPosition: number, animated: boolean) => void;
  /** The FlatList's `key`: a new list per jump, opening at the row jumped to. */
  listKey: string;
  /** Spread on the FlatList. */
  listProps: {
    onScrollToIndexFailed: (info: {
      index: number;
      averageItemLength: number;
      highestMeasuredFrameIndex: number;
    }) => void;
    onStartReached?: () => void;
    maintainVisibleContentPosition?: { minIndexForVisible: number };
  };
}

export function useRowScroll(rows: readonly ListRow[], scope: string): RowScroll {
  const listRef = useRef<FlatList<ListRow>>(null);
  const [lastJump, setJump] = useState<Jump | null>(null);
  const jump = lastJump?.scope === scope ? lastJump : null;
  // Dropped with its list, so coming back to that filter does not revive it.
  if (lastJump && !jump) setJump(null);
  const target = useMemo(
    () => (jump ? rows.findIndex((row) => row.key === jump.key) : -1),
    [jump, rows],
  );
  const head = jump && target >= 0 ? Math.max(0, target - jump.above) : 0;
  const data = useMemo(() => (head === 0 ? rows : rows.slice(head)), [rows, head]);

  // Read by callbacks that outlive a render: the retry runs against the rows on
  // screen when it runs, not those of the render that scheduled it.
  const latestRef = useRef({ rows, head, scope });
  useLayoutEffect(() => {
    latestRef.current = { rows, head, scope };
  });

  const requestRef = useRef<{ index: number; viewPosition: number; animated: boolean }>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRetry = useCallback(() => {
    if (retryRef.current) clearTimeout(retryRef.current);
    retryRef.current = null;
  }, []);
  useEffect(() => cancelRetry, [cancelRetry]);

  const jumpTo = useCallback(
    (index: number) => {
      const latest = latestRef.current;
      const row = latest.rows[index];
      if (!row) return;
      cancelRetry();
      setJump((last) => ({
        id: (last?.id ?? 0) + 1,
        scope: latest.scope,
        key: row.key,
        above: 0,
      }));
    },
    [cancelRetry],
  );

  const scrollToRow = useCallback(
    (index: number, viewPosition: number, animated: boolean) => {
      const at = index - latestRef.current.head;
      if (at < 0) {
        jumpTo(index);
        return;
      }
      // A newer request: the last one's retry must not drag the list back.
      cancelRetry();
      requestRef.current = { index: at, viewPosition, animated };
      listRef.current?.scrollToIndex({ index: at, viewPosition, animated });
    },
    [jumpTo, cancelRetry],
  );

  // scrollToIndex can fire before variable-height rows are measured. The retry
  // re-issues the request as it was made (the same `viewPosition` and
  // `animated`) and is cancelled on unmount.
  const onScrollToIndexFailed = useCallback<RowScroll['listProps']['onScrollToIndexFailed']>(
    (info) => {
      if (info.index - info.highestMeasuredFrameIndex > JUMP_ROWS) {
        jumpTo(info.index + latestRef.current.head);
        return;
      }
      const request = requestRef.current;
      const { viewPosition, animated } =
        request?.index === info.index ? request : { viewPosition: 0.3, animated: true };
      // Nudge to an offset estimate, then retry once layout settles.
      listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated });
      cancelRetry();
      retryRef.current = setTimeout(() => {
        retryRef.current = null;
        const { rows: now, head: from } = latestRef.current;
        if (now.length - from > info.index) {
          listRef.current?.scrollToIndex({ index: info.index, viewPosition, animated });
        }
      }, RETRY_MS);
    },
    [jumpTo, cancelRetry],
  );

  const putBackAbove = useCallback(
    () => setJump((last) => last && { ...last, above: last.above + ROWS_ABOVE }),
    [],
  );

  return {
    listRef,
    data,
    atTop: head === 0,
    scrollToRow,
    listKey: jump ? `jump-${jump.id}` : 'all',
    listProps: {
      onScrollToIndexFailed,
      // Rows put back on top must not push the ones being read down the screen.
      ...(jump && { maintainVisibleContentPosition: KEEP_POSITION }),
      ...(head > 0 && { onStartReached: putBackAbove }),
    },
  };
}

const KEEP_POSITION = { minIndexForVisible: 0 };
