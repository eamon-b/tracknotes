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
 * Every index in is into the whole of `rows`; which of them the list currently
 * holds stays in here. A scroll still waiting for layout is kept by row key,
 * since rows put back above, or folded by a GPS fix, move every index.
 *
 * Each `scope` (filter, search, fold, direction) is a list of its own, as each
 * jump is: FlatList never forgets how far down it once measured, so one list
 * over changing rows would scroll to a guess where it should report a failure.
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
/** The same for an animated scroll, which has to get there first. */
const LANDED_MS = 600;

/** A scroll as it was asked for. */
interface ScrollRequest {
  key: string;
  viewPosition: number;
  animated: boolean;
}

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
  /**
   * Whether the list was started again part-way in. Such a list must have no
   * padding on top: `maintainVisibleContentPosition` holds on to the first child
   * with any of it on screen, and through the padding that is the spacer standing
   * in for the rows put back above, whose own top never moves. The rows below it
   * then shift as its estimated height turns into real rows.
   */
  jumped: boolean;
  scrollToRow: (index: number, viewPosition: number, animated: boolean) => void;
  /** The FlatList's `key`: a new list per scope, and per jump in it. */
  listKey: string;
  /** Spread on the FlatList. */
  listProps: {
    onScrollToIndexFailed: (info: {
      index: number;
      averageItemLength: number;
      highestMeasuredFrameIndex: number;
    }) => void;
    onScrollBeginDrag: () => void;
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
  const jumpId = jump?.id ?? 0;
  /** Rows put back on top since the jump have moved every index. */
  const shifted = (jump?.above ?? 0) > 0;
  const latestRef = useRef({ rows, head, scope, jumpId, shifted });
  useLayoutEffect(() => {
    latestRef.current = { rows, head, scope, jumpId, shifted };
  });

  /** Since the last jump, the hiker has taken hold of the list or asked for another row. */
  const movedOnRef = useRef(false);
  const requestRef = useRef<ScrollRequest>(null);
  const retryRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRetry = useCallback(() => {
    if (retryRef.current) clearTimeout(retryRef.current);
    retryRef.current = null;
  }, []);
  // Nor may a retry outlive the list it was for.
  useEffect(() => cancelRetry, [cancelRetry, scope]);

  const jumpTo = useCallback((key: string) => {
    movedOnRef.current = false;
    setJump((last) => ({
      id: (last?.id ?? 0) + 1,
      scope: latestRef.current.scope,
      key,
      above: 0,
    }));
  }, []);

  const issueRef = useRef<(request: ScrollRequest, checking: boolean) => void>(() => {});
  const issue = useCallback(
    (request: ScrollRequest, checking = false) => {
      // A newer request: the last one's retry must not drag the list back.
      cancelRetry();
      const { rows: now, head: from, jumpId: list, shifted: estimated } = latestRef.current;
      const index = now.findIndex((row) => row.key === request.key);
      if (index < 0) return;
      if (index < from) {
        jumpTo(request.key);
        return;
      }
      movedOnRef.current = true;
      requestRef.current = request;
      const { viewPosition, animated } = request;
      listRef.current?.scrollToIndex({ index: index - from, viewPosition, animated });
      // With its indexes moved, the list places a row it has unmounted by the
      // average height and reports no failure. By now the row is laid out, so
      // asking once more lands on it exactly, and moves nothing if it was right.
      if (checking || !estimated || retryRef.current) return;
      retryRef.current = setTimeout(
        () => {
          retryRef.current = null;
          if (latestRef.current.jumpId === list) issueRef.current(request, true);
        },
        animated ? LANDED_MS : RETRY_MS,
      );
    },
    [jumpTo, cancelRetry],
  );

  useLayoutEffect(() => {
    issueRef.current = issue;
  });

  const scrollToRow = useCallback(
    (index: number, viewPosition: number, animated: boolean) => {
      const row = latestRef.current.rows[index];
      if (row) issue({ key: row.key, viewPosition, animated });
    },
    [issue],
  );

  // scrollToIndex can fire before variable-height rows are measured.
  const onScrollToIndexFailed = useCallback<RowScroll['listProps']['onScrollToIndexFailed']>(
    (info) => {
      const request = requestRef.current;
      if (!request) return;
      if (info.index - info.highestMeasuredFrameIndex > JUMP_ROWS) {
        jumpTo(request.key);
        return;
      }
      // Nudge to an offset estimate, then retry once layout settles.
      listRef.current?.scrollToOffset({
        offset: info.averageItemLength * info.index,
        animated: request.animated,
      });
      retryRef.current = setTimeout(() => issue(request), RETRY_MS);
    },
    [jumpTo, issue],
  );

  const jumpKey = jump?.key;
  const putBackAbove = useCallback(() => {
    setJump((last) => last && { ...last, above: last.above + ROWS_ABOVE });
    // The first rows go back on their own, right after the jump. Once they are
    // laid out, make sure the row jumped to is still the one on top.
    if (jumpKey == null || latestRef.current.shifted || movedOnRef.current) return;
    const list = latestRef.current.jumpId;
    cancelRetry();
    retryRef.current = setTimeout(() => {
      retryRef.current = null;
      if (latestRef.current.jumpId !== list) return;
      issueRef.current({ key: jumpKey, viewPosition: 0, animated: false }, true);
    }, LANDED_MS);
  }, [jumpKey, cancelRetry]);

  const onScrollBeginDrag = useCallback(() => {
    movedOnRef.current = true;
    cancelRetry();
  }, [cancelRetry]);

  return {
    listRef,
    data,
    atTop: head === 0,
    jumped: jump != null,
    scrollToRow,
    listKey: `${scope}#${jumpId}`,
    listProps: {
      onScrollToIndexFailed,
      // The hiker's own scroll is never pulled back to an earlier request.
      onScrollBeginDrag,
      // Rows put back on top must not push the ones being read down the screen.
      ...(jump && { maintainVisibleContentPosition: KEEP_POSITION }),
      ...(head > 0 && { onStartReached: putBackAbove }),
    },
  };
}

const KEEP_POSITION = { minIndexForVisible: 0 };
