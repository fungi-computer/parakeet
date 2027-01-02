import type {
  WhistleInteractionEnd,
  WhistlePresenter,
  WhistleRuntime,
} from "@fungi.computer/whistle";
import {
  createWhistleInteractionHost,
  type WhistleInteractionHost,
  type WhistleMessageNotice,
} from "@fungi.computer/whistle/interaction";
import {
  approvalQueue,
  emptyApprovalQueue,
  type ApprovalCardController,
  type ApprovalQueue,
} from "../core/approval-card.js";
import { DecisionDraft, type AwaitingItem } from "../core/awaiting-answer.js";

/** One interaction a renderer should draw as a dialog or panel. */
export type ParakeetOpenInteraction = Readonly<{
  /** Changes whenever a different interaction opens. */
  key: number;
  /** The renderer-neutral interaction store to draw. */
  host: WhistleInteractionHost;
}>;

/**
 * An attention item shown beside the composer until it is resolved: something
 * failed or waits on the person. Everything else is a toast.
 */
export type ParakeetNotice = Readonly<{
  /** How to color it. */
  tone: "info" | "error";
  /** What happened. */
  message: string;
}>;

/**
 * A transient message a renderer shows as a toast. A command's confirmation of
 * what the person just did is never one: it is an echo and is not announced.
 */
export type ParakeetToast = Readonly<{
  /** How to color it. */
  variant: "info" | "warning" | "error";
  /** What happened. */
  message: string;
  /** The one thing to do about it, when the host offers a place to do it. */
  action?: ParakeetToastAction | undefined;
}>;

/** A toast's way forward, such as opening the host's key settings. */
export type ParakeetToastAction = Readonly<{
  /** The button or link text. */
  label: string;
  /** Called when the person chooses it. */
  onSelect: () => void;
}>;

/** The decisions waiting on the person; the current one shows above the composer. */
export type ParakeetAwaiting = Readonly<{
  /** Every waiting decision, in the order it joined. */
  items: readonly AwaitingItem[];
  /** Keys the person postponed with Later; they wait in the footer row. */
  later: ReadonlySet<string>;
  /** Counts each request to answer, so a stalled item can start over. */
  requests: number;
}>;

/** Work a person approved, from the answer until its result. */
export type ParakeetWork = Readonly<{
  /** Stable identity of the approved request. */
  key: string;
  /** The App and the action, named as the approval card names them. */
  name: string;
  /** When it was approved, in epoch milliseconds, for the elapsed time. */
  since: number;
  /** Recovery on this same work card; only a press calls an action. */
  actions?: readonly Readonly<{
    /** The visible choice, such as Add credit or Try again. */
    label: string;
    /** Called only when the person explicitly selects this choice. */
    onSelect: () => void;
    /** True when this choice is unavailable, including an in-flight retry. */
    disabled?: boolean;
  }>[];
  /** Set for the moment after it failed or its result was lost. */
  ended?:
    | Readonly<{
        /** A lost result warns; a refusal is an error. */
        tone: "warning" | "error";
        /** What the card says happened, in place of the time. */
        words: string;
      }>
    | undefined;
}>;

/** Everything a renderer draws for command conversations. */
export type ParakeetInteractionState = Readonly<{
  /** Decisions that take over the composer instead of opening a dialog. */
  awaiting: ParakeetAwaiting;
  /** The requests that wait for approval, and the one on the card. */
  approvals: ApprovalQueue;
  /** Approved work that still runs, drawn as cards where the question was. */
  work: readonly ParakeetWork[];
  /** The interaction that needs the human, when one does. */
  open?: ParakeetOpenInteraction | undefined;
  /** A manually opened, live panel row from an admitted client entry. */
  inspection?:
    | Readonly<{
        /** Composition-root identity of the admitted client entry. */
        entryId: string;
        /** Stable identity of the panel row being inspected. */
        rowId: string;
      }>
    | undefined;
  /** The latest attention item: it stays until the person resolves it. */
  notice?: ParakeetNotice | undefined;
}>;

/** Parakeet's command conversation store, shared by every renderer. */
export type ParakeetInteractions = Readonly<{
  /** Current state. */
  snapshot: () => ParakeetInteractionState;
  /** Observe changes. */
  subscribe: (listener: () => void) => () => void;
  /** Dismiss the open interaction, cancelling it if it is still running. */
  close: () => void;
  /** Open or dismiss an admitted panel inspection without starting a command. */
  inspect: (inspection: ParakeetInteractionState["inspection"]) => void;
  /** Replace or clear the attention notice, starting a new command turn. */
  report: (notice: ParakeetNotice | undefined) => void;
  /** Announce a transient message to every toast subscriber; false when none listens. */
  toast: (toast: ParakeetToast) => boolean;
  /** Receive transient messages; the renderer decides how to show them. */
  subscribeToasts: (listener: (toast: ParakeetToast) => void) => () => void;
  /** Become the runtime's presenter until the returned disposer runs. */
  attach: (present: WhistleRuntime["present"]) => () => void;
  /** How the most recent interaction ended; a dismissal is not a failure to report. */
  lastEnd: () => WhistleInteractionEnd["status"] | undefined;
  /** The queue of decisions the composer answers. */
  awaiting: Readonly<{
    /** Join the queue; the returned function leaves it. */
    add: (item: AwaitingItem) => () => void;
    /** Leave the queue. */
    remove: (key: string) => void;
    /** Postpone one decision: it leaves the composer but stays waiting. */
    later: (key: string) => void;
    /** Bring back the earliest postponed decision, even over a draft. */
    focus: () => void;
  }>;
  /** Replace the approved work that still runs; empty shows nothing. */
  showWork: (work: readonly ParakeetWork[]) => void;
  /** The requests the approval card shows, one at a time. */
  approvals: Readonly<{
    /** Join the queue; the returned function leaves it. */
    add: (card: ApprovalCardController) => () => void;
    /** Put the next or the previous request on the card. */
    move: (delta: 1 | -1) => void;
    /** The reason started on this exact request, when its card is drawn again. */
    note: (key: string) => string | undefined;
  }>;
}>;

/**
 * Own how commands talk to the human. An interaction opens only when it asks
 * a question, hands off to a URL or shows progress; a command that just
 * reports information emits a toast; ordinary success echoes are silent.
 */
export function createParakeetInteractions(): ParakeetInteractions {
  let state: ParakeetInteractionState = {
    awaiting: {
      items: [],
      later: new Set(),
      requests: 0,
    },
    approvals: emptyApprovalQueue,
    work: [],
  };
  let sequence = 0;
  let lastEnd: WhistleInteractionEnd["status"] | undefined;
  // One unfinished denial reason per record: a card that leaves and comes back
  // for the same revision keeps what the person wrote, another one starts anew.
  const notes = new Map<string, Readonly<{ key: string; note: string }>>();
  const listeners = new Set<() => void>();
  const toastListeners = new Set<(toast: ParakeetToast) => void>();
  const toast = (next: ParakeetToast) => {
    for (const listener of toastListeners) listener(next);
    return toastListeners.size > 0;
  };
  /** Information is a toast; a success only echoes what the person did. */
  const announce = (message: WhistleMessageNotice) => {
    if (message.type === "info")
      toast({ variant: "info", message: message.message });
  };
  const publish = (next: ParakeetInteractionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const setAwaiting = (next: Partial<ParakeetAwaiting>) => {
    publish({ ...state, awaiting: { ...state.awaiting, ...next } });
  };
  const removeAwaiting = (key: string) => {
    const { items, later } = state.awaiting;
    if (!items.some((item) => item.key === key)) return;
    setAwaiting({
      items: items.filter((item) => item.key !== key),
      later: new Set([...later].filter((postponed) => postponed !== key)),
    });
  };
  const addAwaiting = (item: AwaitingItem) => {
    setAwaiting({
      items: [
        ...state.awaiting.items.filter(({ key }) => key !== item.key),
        { ...item, draft: item.draft ?? new DecisionDraft() },
      ],
    });
    return () => {
      removeAwaiting(item.key);
    };
  };
  const setApprovals = (
    cards: readonly ApprovalCardController[],
    selected?: string,
  ) => {
    publish({
      ...state,
      approvals: approvalQueue(cards, state.approvals, selected),
    });
  };
  const closeKey = (key: number) => {
    if (state.open?.key === key) publish({ ...state, open: undefined });
  };
  const presenter: WhistlePresenter = ({ title }) => {
    const key = ++sequence;
    let shown = false;
    let hadRetryableFailure = false;
    const host = createWhistleInteractionHost({
      title,
      onEnd: (end) => {
        lastEnd = end.status;
        leaveQueue?.();
        const message = host.snapshot().message;
        if (!shown) {
          if (end.status === "failed")
            publish({
              ...state,
              notice: { tone: "error", message: end.message },
            });
          else if (message !== undefined) announce(message);
          return;
        }
        // A retried result stays in the same notice row until Done. A
        // progress-only ending is not a completion notice to manufacture.
        if (
          end.status === "handled" &&
          hadRetryableFailure &&
          message !== undefined &&
          message.type !== "progress"
        )
          return;
        const closing = host.snapshot().closing;
        if (end.status === "cancelled" && closing !== undefined)
          announce(closing);
        if (end.status === "handled" && message !== undefined)
          announce(message);
        // Failed interactions retain their failure UI; ordinary results never
        // leave a dialog behind just to confirm the completed action.
        if (end.status !== "failed") closeKey(key);
      },
    });
    let leaveQueue: (() => void) | undefined;
    const unsubscribe = host.subscribe(() => {
      const current = host.snapshot();
      if (current.retryable) hadRetryableFailure = true;
      // A decision is the composer's, never a dialog's, even when the same
      // conversation reached it through a dialog (a row action chooser).
      if (
        leaveQueue === undefined &&
        current.prompt?.request.type === "decision"
      ) {
        if (shown) {
          shown = false;
          closeKey(key);
        }
        leaveQueue = addAwaiting({
          key: `interaction:${String(key)}`,
          arrivedAt: Date.now(),
          host,
        });
        return;
      }
      if (leaveQueue !== undefined || shown) return;
      if (
        current.prompt === undefined &&
        current.handoff === undefined &&
        current.message?.type !== "progress"
      )
        return;
      shown = true;
      const previous = state.open;
      publish({ ...state, open: { key, host }, notice: undefined });
      previous?.host.cancel();
    });
    const session = host.begin();
    return {
      interaction: session.interaction,
      settle: (end) => {
        unsubscribe();
        session.settle(end);
      },
    };
  };
  return {
    snapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      const open = state.open;
      if (open === undefined) return;
      publish({ ...state, open: undefined });
      open.host.cancel();
    },
    inspect: (inspection) => {
      publish({ ...state, inspection });
    },
    report: (notice) => {
      // A new report starts a new turn: forget how the last interaction ended.
      lastEnd = undefined;
      publish({ ...state, notice });
    },
    toast,
    showWork: (work) => {
      if (work.length === 0 && state.work.length === 0) return;
      publish({ ...state, work });
    },
    subscribeToasts: (listener) => {
      toastListeners.add(listener);
      return () => {
        toastListeners.delete(listener);
      };
    },
    approvals: {
      add: (card) => {
        setApprovals([
          ...state.approvals.cards.filter(
            ({ recordId }) => recordId !== card.recordId,
          ),
          card,
        ]);
        return () => {
          if (!state.approvals.cards.includes(card)) return;
          const { note, step } = card.snapshot().state;
          if (note === "" || step === "sending") notes.delete(card.recordId);
          else notes.set(card.recordId, { key: card.key, note });
          setApprovals(state.approvals.cards.filter((held) => held !== card));
        };
      },
      move: (delta) => {
        const { cards, position } = state.approvals;
        const next = cards[position - 1 + delta];
        if (next !== undefined) setApprovals(cards, next.recordId);
      },
      note: (key) => [...notes.values()].find((held) => held.key === key)?.note,
    },
    attach: (present) => present(presenter),
    lastEnd: () => lastEnd,
    awaiting: {
      add: addAwaiting,
      remove: removeAwaiting,
      later: (key) => {
        if (!state.awaiting.items.some((item) => item.key === key)) return;
        setAwaiting({
          later: new Set([...state.awaiting.later, key]),
        });
      },
      focus: () => {
        const { items, later, requests } = state.awaiting;
        const earliest = [...items]
          .sort((left, right) => left.arrivedAt - right.arrivedAt)
          .find((item) => later.has(item.key));
        setAwaiting({
          later:
            earliest === undefined
              ? later
              : new Set([...later].filter((key) => key !== earliest.key)),
          requests: requests + 1,
        });
      },
    },
  };
}
