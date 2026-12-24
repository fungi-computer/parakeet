import { useEffect, useRef, useSyncExternalStore } from "react";

import { approvalCardKey, createApprovalCard } from "./core/approval-card.js";
import type { ApprovalSource } from "./core/approval-decision.js";
import type { ParakeetInteractions } from "./commands/interactions.js";

const noApproval = () => undefined;
const noSubscription = () => () => undefined;

/**
 * Put one source's pending approval on the card above the composer for as long
 * as the person may answer it. A changed record, revision, fingerprint or right
 * is another card: only the request on screen can be answered.
 */
export function useApprovalAwaiting(
  options: Readonly<{
    source: ApprovalSource | undefined;
    store: ParakeetInteractions;
    /** The person's home folder, which paths are shortened against. */
    home: string;
    /** Cells one line of the card's content takes. */
    width: number;
    /** The longest denial note. */
    noteLimit: number;
    /** An error that reached the person as a refusal. */
    onFailure: (cause: unknown) => void;
  }>,
): void {
  const { source, store } = options;
  const view = useSyncExternalStore(
    source?.subscribe ?? noSubscription,
    source?.snapshot ?? noApproval,
  );
  // Only another request makes another card: a resize, a fresh callback or a
  // reread of the same revision must not take what the person did on it.
  const latest = useRef({ options, view });
  latest.current = { options, view };
  const key = view?.canAnswer === true ? approvalCardKey(view) : undefined;
  useEffect(() => {
    const { options, view } = latest.current;
    if (source === undefined || view === undefined || key === undefined)
      return undefined;
    const card = createApprovalCard({
      view,
      source,
      home: options.home,
      columns: options.width,
      noteLimit: options.noteLimit,
      note: store.approvals.note(key),
      onRefusal: (message) => {
        store.toast({ variant: "error", message });
      },
      onFailure: (cause) => {
        latest.current.options.onFailure(cause);
      },
      onAnswered: () => {
        leave();
      },
    });
    const leave = store.approvals.add(card);
    return () => {
      leave();
      card.dispose();
    };
  }, [source, key, store]);
}
