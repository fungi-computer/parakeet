/**
 * How an Agent's face shows what its chat is doing: the one mapping the
 * desktop's top bar and Grove share.
 *
 * @packageDocumentation
 */
import type { AgentActivityPhase } from "@fungi.computer/agar";

/** A phase must last this long to be shown, and then stays this long. */
const CHAT_HOLD_MS = 400;
/** One step of the thinking dance. */
const CHAT_DANCE_MS = 400;
/** How long the face shows that a turn ended. */
const CHAT_REACTION_MS = 2_000;
/** After this long with nothing new, the face dozes. */
const CHAT_QUIET_MS = 30_000;

/** How the top bar's face is drawn, and when that changes by itself. */
export type ChatMood = Readonly<{
  activity:
    "idle" | "listening" | "processing" | "thinking" | "speaking" | "error";
  expression:
    "normal" | "confused" | "nervous" | "happy" | "dead" | "sad" | "sleepy";
  /** Milliseconds into the phase at which to read again; null holds. */
  until: number | null;
}>;

const working = {
  typing: { activity: "listening", expression: "normal" },
  sending: { activity: "processing", expression: "normal" },
  queued: { activity: "processing", expression: "normal" },
  thinking: { activity: "thinking", expression: "normal" },
  compacting: { activity: "thinking", expression: "normal" },
  tool: { activity: "processing", expression: "confused" },
  responding: { activity: "speaking", expression: "normal" },
  retrying: { activity: "thinking", expression: "nervous" },
} as const;

/**
 * The face for a phase shown for `elapsed` milliseconds. While thinking it
 * dances: each change of expression hops with that expression's own motion,
 * over the thinking sway. A person who asked for less motion sees it hold.
 */
export function chatMood(
  phase: AgentActivityPhase,
  elapsed: number,
  still: boolean,
): ChatMood {
  if ((phase === "thinking" || phase === "compacting") && !still) {
    const beat = Math.floor(elapsed / CHAT_DANCE_MS);
    return {
      activity: "thinking",
      expression: beat % 2 === 0 ? "normal" : "happy",
      until: (beat + 1) * CHAT_DANCE_MS,
    };
  }
  // Waiting on the person is calm and never dozes; a status dot says so.
  if (phase === "waiting")
    return { activity: "idle", expression: "normal", until: null };
  if (phase !== "idle" && phase !== "done" && phase !== "failed")
    return { ...working[phase], until: null };
  if (phase !== "idle" && elapsed < CHAT_REACTION_MS)
    return phase === "done"
      ? { activity: "idle", expression: "happy", until: CHAT_REACTION_MS }
      : { activity: "error", expression: "dead", until: CHAT_REACTION_MS };
  if (elapsed >= CHAT_QUIET_MS)
    return { activity: "idle", expression: "sleepy", until: null };
  return {
    activity: "idle",
    expression: phase === "failed" ? "sad" : "normal",
    until: CHAT_QUIET_MS,
  };
}

/** What needs the person most comes first. */
const pressingOrder: readonly (readonly AgentActivityPhase[])[] = [
  ["waiting"],
  ["failed"],
  ["thinking", "compacting", "tool", "retrying", "sending", "queued"],
  ["responding"],
];

/**
 * The one phase to show when several apply: waiting for you, then failed, then
 * thinking, then speaking, then the calm ones in the order given.
 */
export function mostPressing(
  first: AgentActivityPhase,
  ...others: readonly AgentActivityPhase[]
): AgentActivityPhase {
  const phases = [first, ...others];
  for (const names of pressingOrder) {
    const found = phases.find((phase) => names.includes(phase));
    if (found !== undefined) return found;
  }
  return first;
}

/** What a face has drawn, and what is waiting to be drawn. */
export type ChatFaceState = Readonly<{
  shown: AgentActivityPhase | null;
  shownAt: number;
  next: AgentActivityPhase | null;
  nextSince: number;
}>;

/** No face drawn yet. */
export const unshownChat: ChatFaceState = {
  shown: null,
  shownAt: 0,
  next: null,
  nextSince: 0,
};

/** One reading of the face. */
export type ChatFace = Readonly<{
  state: ChatFaceState;
  mood: ChatMood | null;
  wakeAt: number | null;
}>;

/**
 * The face at `now`, given what the chat reports. A phase is drawn
 * once it has lasted, so a quick wait does not flicker, and each one drawn
 * stays at least as long. `wakeAt` is when to read again with no new report.
 */
export function chatFace(
  state: ChatFaceState,
  reported: AgentActivityPhase | null,
  now: number,
  still: boolean,
): ChatFace {
  let { shown, shownAt, next, nextSince } = state;
  if (reported !== next) {
    next = reported;
    nextSince = now;
  }
  const due = nextSince + CHAT_HOLD_MS;
  if (next !== shown && now >= due) {
    shown = next;
    shownAt = now;
  }
  const mood = shown === null ? null : chatMood(shown, now - shownAt, still);
  const wakes = [
    ...(next === shown ? [] : [due]),
    ...(mood?.until ? [shownAt + mood.until] : []),
  ];
  return {
    state: { shown, shownAt, next, nextSince },
    mood,
    wakeAt: wakes.length === 0 ? null : Math.min(...wakes),
  };
}
