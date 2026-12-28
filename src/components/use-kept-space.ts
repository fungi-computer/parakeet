import type { Virtualizer } from "@tanstack/react-virtual";
import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";

/** One message row's size, and the empty space held under it. */
type Kept = Readonly<{
  /** The row's own height, without the held space. */
  natural: number;
  width: number;
  space: number;
  /** The height of every row under it. */
  below: number;
}>;

export type Thread = Virtualizer<HTMLDivElement, Element>;

function heldSpace(row: HTMLElement): number {
  return Number.parseFloat(row.style.paddingBottom) || 0;
}

/** The space to hold under a row that is now `natural` high. */
function spaceFor(
  last: Kept | undefined,
  now: Omit<Kept, "space">,
  following: boolean,
): number {
  // A window of another width wraps the words anew; nothing held still fits.
  if (last?.width !== now.width) return 0;
  // Each frame pays back as much as it adds under the row, never more, so that
  // nothing on screen steps back.
  const grown = following ? Math.max(0, now.below - last.below) : 0;
  return Math.max(0, last.space + last.natural - now.natural - grown);
}

/** Measure every mounted message row and hold or give back its space. */
function keepSpace(
  thread: Thread,
  rows: Map<unknown, Kept>,
  following: boolean,
): void {
  const mounted = new Map<number, readonly [unknown, HTMLElement]>();
  for (const [key, row] of thread.elementsCache)
    if (row instanceof HTMLElement && row.isConnected)
      mounted.set(thread.indexFromElement(row), [key, row]);
  if (mounted.size === 0) return;
  const first = Math.min(...mounted.keys());
  let changed = false;
  let below = 0;
  for (let index = thread.options.count - 1; index >= first; index -= 1) {
    const found = mounted.get(index);
    if (found === undefined) {
      below += thread.measurementsCache[index]?.size ?? 0;
      continue;
    }
    const [key, row] = found;
    const held = heldSpace(row);
    const natural = row.offsetHeight - held;
    if (row.dataset.parakeetEntry === "user" && natural > 0) {
      const now = { natural, width: row.offsetWidth, below };
      const space = spaceFor(rows.get(key), now, following);
      rows.set(key, { ...now, space });
      if (space !== held) {
        row.style.paddingBottom = space === 0 ? "" : `${String(space)}px`;
        changed = true;
      }
    }
    below += natural;
  }
  if (!changed) return;
  // The rows that grew are told first: a thread told only of the shorter row
  // would be too short for a moment, and pull the scroller back.
  for (const [index, [, row]] of [...mounted].sort(([a], [b]) => b - a))
    thread.resizeItem(index, row.offsetHeight);
}

/**
 * A message row that gets shorter, as when its waiting line leaves, keeps the
 * space and gives it back as the thread under it grows: more of a reply, a new
 * row or the next message. A row that comes back into view keeps it too.
 */
export function useKeptSpace(
  thread: Thread,
  scrollerRef: RefObject<HTMLDivElement | null>,
  followingRef: Readonly<{ current: boolean }>,
): void {
  const rows = useRef(new Map<unknown, Kept>());
  const keep = useCallback(() => {
    keepSpace(thread, rows.current, followingRef.current);
  }, [thread, followingRef]);
  // Each commit is measured before it is painted, and so is a change made
  // inside a row, or a picture that has just loaded.
  useLayoutEffect(() => {
    keep();
    const scroller = scrollerRef.current;
    if (scroller === null) return undefined;
    const measure = () => {
      flushSync(keep);
    };
    const observer = new MutationObserver(measure);
    observer.observe(scroller, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    scroller.addEventListener("load", measure, true);
    return () => {
      observer.disconnect();
      scroller.removeEventListener("load", measure, true);
    };
  });
}
