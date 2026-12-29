/**
 * How an Agent's face shows what its chat is doing: the one mapping the
 * desktop's top bar and Grove share.
 *
 * @packageDocumentation
 */
import type { AgentActivityPhase } from "@fungi.computer/agar";
import type { FacePerformance } from "@fungi.computer/sprite-zdog/performance";
import {
  faceMotion,
  type FaceManner,
  type FaceMotion,
  type FaceTouch,
} from "./agent-gestures.js";
export type { FaceTouch } from "./agent-gestures.js";

/** A phase must last this long to be shown, and then stays this long. */
const CHAT_HOLD_MS = 400;
/** How long the face shows that a turn ended. */
const CHAT_REACTION_MS = 2_000;
/** After this long with nothing new, the face dozes. */
const CHAT_QUIET_MS = 30_000;

/** How the top bar's face is drawn, and when that changes by itself. */
type ChatMood = Readonly<{
  activity: NonNullable<ChatFace["mood"]>["activity"];
  expression: NonNullable<ChatFace["mood"]>["expression"];
  /** The pose and small gestures that go with it. */
  manner: FaceManner;
  /** Milliseconds into the phase at which to read again; null holds. */
  until: number | null;
}>;

/** Work keeps one face from start to end, so a busy turn does not flicker. */
const thinking = {
  activity: "thinking",
  expression: "normal",
  manner: "thinking",
} as const;
const doing = {
  activity: "processing",
  expression: "normal",
  manner: "doing",
} as const;
const busy = {
  typing: { activity: "listening", expression: "normal", manner: "reading" },
  sending: thinking,
  queued: thinking,
  thinking,
  compacting: thinking,
  tool: doing,
  retrying: { ...thinking, expression: "nervous" },
  responding: {
    activity: "speaking",
    expression: "normal",
    manner: "talking",
  },
  // Waiting on the person never dozes; a status dot says so too.
  waiting: { activity: "idle", expression: "normal", manner: "asking" },
} as const;

/** The face for a phase shown for `elapsed` milliseconds. */
function chatMood(phase: AgentActivityPhase, elapsed: number): ChatMood {
  if (phase !== "idle" && phase !== "done" && phase !== "failed")
    return { ...busy[phase], until: null };
  if (phase === "done" && elapsed < CHAT_REACTION_MS)
    return {
      activity: "idle",
      expression: "happy",
      manner: "pleased",
      until: CHAT_REACTION_MS,
    };
  if (elapsed >= CHAT_QUIET_MS)
    return {
      activity: "idle",
      expression: "sleepy",
      manner: "dozing",
      until: null,
    };
  return {
    activity: "idle",
    ...(phase === "failed"
      ? { expression: "sad", manner: "sorry" }
      : { expression: "normal", manner: "resting" }),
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
  motion: FaceMotion | null;
}>;

/** No face drawn yet. */
export const unshownChat: ChatFaceState = {
  shown: null,
  shownAt: 0,
  next: null,
  nextSince: 0,
  motion: null,
};

/** One reading of the face. */
export type ChatFace = Readonly<{
  state: ChatFaceState;
  /** Null while no chat says anything: the Agent's own look, at rest. */
  mood: Readonly<{
    activity: "idle" | "listening" | "processing" | "thinking" | "speaking";
    expression: "normal" | "nervous" | "happy" | "sad" | "sleepy";
  }> | null;
  /** The pose and gesture to draw; a new object is a new gesture. */
  performance: FacePerformance;
  /** When to read again with no new report. */
  wakeAt: number | null;
}>;

/**
 * The face at `now`, given what the chat reports. A phase is drawn
 * once it has lasted, so a quick wait does not flicker, and each one drawn
 * stays at least as long. `still` is for a person who asked for less motion,
 * and `touch` is what they just did to the face.
 */
export function chatFace(
  state: ChatFaceState,
  reported: AgentActivityPhase | null,
  now: number,
  options: Readonly<{ still: boolean; touch?: FaceTouch | undefined }>,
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
  const mood = shown === null ? null : chatMood(shown, now - shownAt);
  const motion = faceMotion(
    state.motion,
    mood?.manner ?? "resting",
    now,
    options,
  );
  const wakes = [
    ...(next === shown ? [] : [due]),
    ...(mood?.until ? [shownAt + mood.until] : []),
    ...(motion.next === null ? [] : [motion.next]),
  ];
  return {
    state: { shown, shownAt, next, nextSince, motion },
    mood: mood && { activity: mood.activity, expression: mood.expression },
    performance: motion.performance,
    wakeAt: wakes.length === 0 ? null : Math.min(...wakes),
  };
}
