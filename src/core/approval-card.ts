import {
  approvalCardCopy,
  approvalRefusal,
  type ApprovalAnswerInput,
  type ApprovalCardCopy,
  type ApprovalDecision,
  type ApprovalEntry,
  type ApprovalFacts,
  type ApprovalSource,
} from "./approval-decision.js";

/** Approve is dead this long after a card appears, changes or comes back to the front. */
export const approvalSettleMs = 500;
/** Content of more lines than this starts clipped, with a button that shows all. */
const wholeLines = 8;
/** How many lines a clipped card shows. */
const clippedLines = 5;

/** Which question the card asks now. */
export type ApprovalCardStep =
  /** Deny or approve once. */
  | "review"
  /** The optional reason of a denial. */
  | "why-not"
  /** The second step of a standing permission. */
  | "rule"
  /** An answer is on its way; nothing else is taken. */
  | "sending"
  /** The request lapsed while it was on screen. Nothing ran. */
  | "over";

/** Everything the card remembers about one request. */
export type ApprovalCardState = Readonly<{
  /** The question on screen. */
  step: ApprovalCardStep;
  /** The half second is over: an approval pressed now was meant for this card. */
  armed: boolean;
  /** All lines of a long content are on screen. */
  whole: boolean;
  /** The details are open. */
  details: boolean;
  /** The reason written so far. */
  note: string;
  /** The standing permission is on; this request still waits for its own answer. */
  ruleOn: boolean;
}>;

/** What the state machine must know about the request itself. */
export type ApprovalCardLimits = Readonly<{
  /** The exact content can be put on screen at all. */
  showable: boolean;
  /** The content is clipped until the person asks for all of it. */
  long: boolean;
  /** What confirming the standing permission does; absent when none is offered. */
  rule: "always-allow" | "family" | undefined;
  /** The longest reason. */
  noteLimit: number;
}>;

/**
 * What a person did on the card, or the half second ending. Only the Approve
 * button, or its number while the card has the keys, sends `approve`; nothing
 * is preselected.
 */
export type ApprovalCardAction = Readonly<
  | {
      /** The card came on screen, or its tab came back to the front. */
      type: "appear";
    }
  | {
      /** The half second since then is over. */
      type: "settled";
    }
  | {
      /** The Approve button was pressed. */
      type: "approve";
    }
  | {
      /** Deny was pressed: first it asks why, then it sends. */
      type: "deny";
    }
  | {
      /** The reason changed. */
      type: "note";
      /** The whole reason now. */
      text: string;
    }
  | {
      /** One step back to the request. */
      type: "back";
    }
  | {
      /** Show or hide the details. */
      type: "details";
    }
  | {
      /** Show every line of a long content. */
      type: "show-all";
    }
  | {
      /** Open the second step of the standing permission. */
      type: "rule";
    }
  | {
      /** Give the standing permission. */
      type: "confirm-rule";
    }
  | {
      /** The request lapsed. */
      type: "expired";
    }
  | {
      /** The answer came back without ending the request. */
      type: "returned";
      /** The standing permission is on now. */
      ruleOn: boolean;
    }
>;

/** What the card's owner must now do. */
export type ApprovalCardEffect = Readonly<
  | {
      /** Send this answer. */
      type: "answer";
      /** What the person decided. */
      decision: ApprovalDecision;
      /** Why not, when the person said. */
      note?: string;
    }
  | {
      /** Turn the family's standing permission on. */
      type: "grant";
    }
>;

/** What one action makes of a card. */
export type ApprovalCardOutcome = Readonly<{
  /** The card after the action. */
  state: ApprovalCardState;
  /** What its owner must do, if anything. */
  effect?: ApprovalCardEffect;
}>;

/** How every card starts, and what a changed request starts again. */
export const initialApprovalCardState: ApprovalCardState = {
  step: "review",
  armed: false,
  whole: false,
  details: false,
  note: "",
  ruleOn: false,
};

/** Whether an `approve` would be taken now. */
export function canApprove(
  state: ApprovalCardState,
  limits: ApprovalCardLimits,
): boolean {
  return state.step === "review" && state.armed && limits.showable;
}

/**
 * The one set of rules both renderers follow. Every step that puts another
 * button where a press just landed starts the half second again, so a double
 * press never reaches a button the person had not seen.
 */
export function reduceApprovalCard(
  state: ApprovalCardState,
  action: ApprovalCardAction,
  limits: ApprovalCardLimits,
): ApprovalCardOutcome {
  const to = (next: Partial<ApprovalCardState>) => ({
    state: { ...state, armed: false, ...next },
  });
  if (state.step === "over") return { state };
  // An answer on its way may already count: its owner says how it ended.
  if (action.type === "expired")
    return state.step === "sending" ? { state } : to({ step: "over" });
  if (action.type === "settled") return to({ armed: true });
  if (action.type === "appear") return to({});
  if (state.step === "sending")
    return action.type === "returned"
      ? to({ step: "review", ruleOn: action.ruleOn })
      : { state };
  switch (action.type) {
    case "approve":
      return canApprove(state, limits)
        ? {
            ...to({ step: "sending" }),
            effect: { type: "answer", decision: "approve" },
          }
        : { state };
    case "deny": {
      if (state.step === "review") return to({ step: "why-not" });
      if (state.step !== "why-not") return { state };
      const note = state.note.trim();
      return {
        ...to({ step: "sending" }),
        effect:
          note === ""
            ? { type: "answer", decision: "deny" }
            : { type: "answer", decision: "deny", note },
      };
    }
    case "note":
      return state.step === "why-not"
        ? { state: { ...state, note: action.text.slice(0, limits.noteLimit) } }
        : { state };
    case "back":
      return state.step === "review" ? { state } : to({ step: "review" });
    case "details":
      return state.step === "review"
        ? to({ details: !state.details })
        : { state };
    case "show-all":
      return state.step === "review" && limits.long && !state.whole
        ? { state: { ...state, whole: true } }
        : { state };
    case "rule":
      return state.step === "review" &&
        state.details &&
        !state.ruleOn &&
        limits.rule !== undefined
        ? to({ step: "rule" })
        : { state };
    case "confirm-rule":
      if (state.step !== "rule" || !state.armed || !limits.showable)
        return { state };
      return {
        ...to({ step: "sending" }),
        effect:
          limits.rule === "family"
            ? { type: "grant" }
            : { type: "answer", decision: "always-allow" },
      };
    case "returned":
      return { state };
  }
}

/** The first lines of one value on a card of `columns` cells, and how many it has. */
function measure(value: string, columns: number, room: number) {
  let lines = 0;
  const kept: string[] = [];
  for (const line of value.split("\n")) {
    const cells = Array.from(line);
    const rows = Math.max(1, Math.ceil(cells.length / columns));
    const left = room - lines;
    if (left > 0)
      kept.push(rows <= left ? line : cells.slice(0, left * columns).join(""));
    lines += rows;
  }
  return { lines, first: kept.join("\n") };
}

/** How much room one content takes. */
type ApprovalContentLines = Readonly<{
  /** Every line of it. */
  total: number;
  /** Its first lines, when it is long. */
  clipped: readonly ApprovalEntry[] | undefined;
}>;

/** The lines a content takes, and its first ones when it is long. */
function clipApprovalContent(
  content: readonly ApprovalEntry[],
  columns: number,
): ApprovalContentLines {
  let total = 0;
  const clipped: ApprovalEntry[] = [];
  for (const { label, value } of content) {
    const { lines, first } = measure(value, columns, clippedLines - total);
    if (total < clippedLines) clipped.push({ label, value: first });
    total += lines;
  }
  return { total, clipped: total > wholeLines ? clipped : undefined };
}

/** What both renderers draw for one request. */
export type ApprovalCardView = Readonly<{
  /** The words. */
  copy: ApprovalCardCopy;
  /** The state of the card. */
  state: ApprovalCardState;
  /** The content on screen now: all of it, or its first lines. */
  content: readonly ApprovalEntry[];
  /** How many lines "Show all" would show, while the content is cut. */
  hiddenLines: number | undefined;
  /** An `approve` would be taken now. */
  canApprove: boolean;
}>;

/** One request on a card: its state, and the only way to answer it. */
export type ApprovalCardController = Readonly<{
  /** Display-only quote of the exact request on this card. */
  preview?: Readonly<{
    /** The ledger record on this card. */
    recordId: string;
    /** The revision the person is looking at. */
    revision: number;
    /** When this card's quote lapses, in epoch milliseconds. */
    expiresAt: number;
    /** The same enforced ceiling as the approval view. */
    priceMilliunits: number;
  }>;
  /** The exact request: its record, revision and fingerprint. */
  key: string;
  /** The record. */
  recordId: string;
  /** When it was asked. */
  requestedAt: number;
  /** The longest reason of a denial. */
  noteLimit: number;
  /** What to draw. */
  snapshot: () => ApprovalCardView;
  /** Observe it changing. */
  subscribe: (listener: () => void) => () => void;
  /** Apply what the person did. */
  dispatch: (action: ApprovalCardAction) => void;
  /** Follow the renderer's width, so "all lines" counts the lines it draws. */
  resize: (columns: number) => void;
  /** Stop the half second. */
  dispose: () => void;
}>;

/** What one card needs from its surface. */
export type ApprovalCardOptions = Readonly<{
  /** The request as it is shown. */
  view: ApprovalFacts;
  /** Where the request comes from and its answer goes. */
  source: ApprovalSource;
  /** The person's home folder, which a path is shortened against. */
  home: string;
  /** Cells one line of content takes. */
  columns: number;
  /** The longest reason of a denial. */
  noteLimit: number;
  /** A reason the person had started before this card was drawn again. */
  note?: string | undefined;
  /** Tell the person why an answer was not taken. */
  onRefusal: (message: string) => void;
  /** An error reached the person as a refusal; report its cause. */
  onFailure: (cause: unknown) => void;
  /** The answer was taken: the request is over for this person. */
  onAnswered: () => void;
}>;

/** Identify exactly what a card shows. A different key is a different card. */
export function approvalCardKey(view: ApprovalFacts): string {
  return JSON.stringify([
    view.record.recordId,
    view.record.revision,
    view.fingerprint,
  ]);
}

/**
 * Hold one request on a card. Its answer names the record, the revision and the
 * fingerprint that were shown, and is sent only while the source still has them.
 */
export function createApprovalCard(
  options: ApprovalCardOptions,
): ApprovalCardController {
  const { view, source, onFailure: reportCatchFailure } = options;
  const { record } = view;
  const key = approvalCardKey(view);
  const copy = approvalCardCopy(view, source, {
    home: options.home,
    now: Date.now(),
  });
  let columns = options.columns;
  let clip = clipApprovalContent(copy.content, columns);
  let state: ApprovalCardState = {
    ...initialApprovalCardState,
    note: options.note ?? "",
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const limits = (): ApprovalCardLimits => ({
    showable: copy.unshowable === undefined,
    long: clip.clipped !== undefined,
    rule:
      source.review !== undefined
        ? copy.rule === undefined
          ? undefined
          : "always-allow"
        : source.family === undefined
          ? undefined
          : "family",
    noteLimit: options.noteLimit,
  });
  const draw = (): ApprovalCardView => ({
    copy,
    state,
    content: state.whole ? copy.content : (clip.clipped ?? copy.content),
    hiddenLines:
      clip.clipped === undefined || state.whole ? undefined : clip.total,
    canApprove: canApprove(state, limits()),
  });
  let drawn = draw();
  const publish = () => {
    drawn = draw();
    for (const listener of listeners) listener();
  };
  const current = () => {
    const now = source.snapshot();
    return now?.canAnswer === true && approvalCardKey(now) === key;
  };
  const send = async (effect: ApprovalCardEffect) => {
    let ruleOn = state.ruleOn;
    let answered = false;
    // Nothing ran as far as this card knows; only then may it say so.
    let unanswered = true;
    try {
      if (!current()) {
        options.onRefusal(approvalRefusal("not-pending", "approve"));
        return;
      }
      if (effect.type === "grant") {
        ruleOn = (await source.family?.enable()) === true;
        return;
      }
      const pinned = {
        recordId: record.recordId,
        decision: effect.decision,
        expectedRevision: record.revision,
      };
      const answer: ApprovalAnswerInput =
        view.fingerprint === undefined
          ? pinned
          : { ...pinned, fingerprint: view.fingerprint };
      unanswered = false;
      const result = await source.answer(
        effect.note === undefined
          ? answer
          : { ...answer, denialNote: effect.note },
      );
      if (result.kind === "refused") {
        unanswered = result.reason === "expired";
        options.onRefusal(
          approvalRefusal(
            result.reason ?? "unknown",
            effect.decision,
            result.stands,
          ),
        );
        // The card on screen named an older request. Show the current one, so
        // the next press answers what the person then sees.
        if (result.reason === "stale-revision")
          await source.reread?.().catch((cause: unknown) => {
            reportCatchFailure(cause);
            options.onRefusal(
              "Couldn't read the request again. Press again to retry.",
            );
          });
      } else {
        answered = true;
        options.onAnswered();
      }
    } catch (cause) {
      reportCatchFailure(cause);
      options.onRefusal(
        "Couldn't send your answer. It may not have been recorded.",
      );
    } finally {
      // An answered card stays closed; its owner takes it off the screen.
      if (!answered) {
        dispatch({ type: "returned", ruleOn });
        if (unanswered && Date.now() >= record.expiresAt)
          dispatch({ type: "expired" });
      }
    }
  };
  const dispatch = (action: ApprovalCardAction) => {
    const before = state;
    const outcome = reduceApprovalCard(state, action, limits());
    state = outcome.state;
    if (state === before) return;
    // Any change that left the card unarmed starts its half second again.
    if (!state.armed && action.type !== "note") {
      clearTimeout(timer);
      if (state.step === "review" || state.step === "rule")
        timer = setTimeout(() => {
          dispatch({ type: "settled" });
        }, approvalSettleMs);
    }
    publish();
    if (outcome.effect !== undefined) void send(outcome.effect);
  };
  // Beyond this a timer fires at once; the host ends such a request itself.
  const lapse = Math.min(record.expiresAt - Date.now(), 2 ** 31 - 1);
  const expiry = setTimeout(
    () => {
      dispatch({ type: "expired" });
    },
    Math.max(0, lapse),
  );
  return {
    key,
    ...(view.priceMilliunits !== undefined && {
      preview: {
        recordId: record.recordId,
        revision: record.revision,
        expiresAt: record.expiresAt,
        priceMilliunits: view.priceMilliunits,
      },
    }),
    recordId: record.recordId,
    requestedAt: record.requestedAt,
    noteLimit: options.noteLimit,
    snapshot: () => drawn,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch,
    resize: (next) => {
      if (next === columns) return;
      columns = next;
      clip = clipApprovalContent(copy.content, columns);
      publish();
    },
    dispose: () => {
      clearTimeout(expiry);
      clearTimeout(timer);
    },
  };
}

/** The requests that wait on this person, and the one on the card. */
export type ApprovalQueue = Readonly<{
  /** Every waiting request, oldest first. */
  cards: readonly ApprovalCardController[];
  /** The one on the card. */
  current?: ApprovalCardController | undefined;
  /** One-based place of `current`. */
  position: number;
}>;

/** No request waits. */
export const emptyApprovalQueue: ApprovalQueue = { cards: [], position: 0 };

/**
 * Place the requests oldest first and keep the one on the card there: a new
 * request only changes the number. When the one on the card is over, the next
 * oldest takes its place.
 */
export function approvalQueue(
  cards: readonly ApprovalCardController[],
  previous: ApprovalQueue,
  selected = previous.current?.recordId,
): ApprovalQueue {
  const ordered = [...cards].sort(
    (left, right) => left.requestedAt - right.requestedAt,
  );
  const at = ordered.findIndex((card) => card.recordId === selected);
  const index =
    at >= 0
      ? at
      : Math.min(Math.max(0, previous.position - 1), ordered.length - 1);
  const current = ordered[index];
  return current === undefined
    ? emptyApprovalQueue
    : { cards: ordered, current, position: index + 1 };
}
