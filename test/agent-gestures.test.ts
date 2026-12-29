import type { AgentActivityPhase } from "@fungi.computer/agar";
import {
  gestureDurationMs,
  type FaceGestureName,
} from "@fungi.computer/sprite-zdog/performance";
import { expect, it } from "vitest";

import { chatFace, unshownChat, type FaceTouch } from "../src/agent-mood.js";

type Played = Readonly<{ name: FaceGestureName; from: number; to: number }>;

/** Follow the face's own wakes, as its host does, from `start` for `forMs`. */
function watch(
  report: (elapsed: number) => AgentActivityPhase | null,
  forMs: number,
  options: Readonly<{
    start?: number;
    still?: boolean;
    touches?: readonly (readonly [at: number, touch: FaceTouch])[];
    changes?: readonly number[];
  }> = {},
) {
  const start = options.start ?? 1_000_000;
  const touches = [...(options.touches ?? [])];
  const changes = [...(options.changes ?? [])];
  const played: Played[] = [];
  const holds: string[] = [];
  let state = unshownChat;
  let drawn: object | undefined;
  let at = 0;
  let reads = 0;
  while (at <= forMs) {
    const touch = touches[0]?.[0] === at ? touches.shift()?.[1] : undefined;
    if (changes[0] === at) changes.shift();
    const face = chatFace(state, report(at), start + at, {
      still: options.still ?? false,
      touch,
    });
    state = face.state;
    reads += 1;
    const { gesture, hold } = face.performance;
    if (holds.at(-1) !== hold) holds.push(hold);
    if (face.performance !== drawn && gesture)
      played.push({
        name: gesture.name,
        from: at,
        to: at + gestureDurationMs(gesture.name),
      });
    drawn = face.performance;
    const next = Math.min(
      face.wakeAt === null ? Infinity : face.wakeAt - start,
      touches[0]?.[0] ?? Infinity,
      changes[0] ?? Infinity,
    );
    // A wake that is not ahead would spin the host.
    expect(next).toBeGreaterThan(at);
    at = next;
  }
  return { played, holds, reads };
}

const phases = [
  "idle",
  "typing",
  "thinking",
  "tool",
  "responding",
  "waiting",
  "failed",
] as const satisfies readonly AgentActivityPhase[];

it.each(phases)(
  "plays one gesture at a time while %s, with a rest between, never one twice running",
  (phase) => {
    for (const start of [0, 1_234_567, 1_790_000_000_000]) {
      const { played } = watch(() => phase, 28_000, { start });
      expect(played.length).toBeGreaterThan(1);
      for (const [index, gesture] of played.entries()) {
        const before = played[index - 1];
        if (!before) continue;
        expect(gesture.name).not.toBe(before.name);
        expect(gesture.from - before.to).toBeGreaterThanOrEqual(500);
      }
    }
  },
);

it("spaces work unevenly, and more widely as it goes on", () => {
  const { played } = watch(() => "thinking", 600_000);
  const rests = played
    .slice(1)
    .map((gesture, index) => gesture.from - (played[index]?.to ?? 0));
  const mean = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;
  expect(new Set(rests).size).toBeGreaterThan(rests.length / 2);
  expect(Math.min(...rests)).toBeGreaterThanOrEqual(1_200);
  expect(Math.max(...rests)).toBeLessThanOrEqual(6_400);
  expect(mean(rests.slice(-30))).toBeGreaterThan(mean(rests.slice(0, 8)) * 1.3);
  // Every one of its gestures is seen, not one favourite.
  expect(new Set(played.map(({ name }) => name))).toEqual(
    new Set(["blink", "ponder", "glance", "tilt", "wiggle"]),
  );
});

it("gives the same gestures for the same times, and others at another time", () => {
  const names = (start: number) =>
    watch(() => "thinking", 120_000, { start }).played;
  expect(names(5_000)).toEqual(names(5_000));
  expect(names(5_000)).not.toEqual(names(6_000));
});

it("moves only between its two working poses in a turn", () => {
  const changes = Array.from({ length: 40 }, (_, index) => (index + 1) * 500);
  const { holds, played } = watch(
    (at) => (Math.floor(at / 500) % 2 === 0 ? "thinking" : "tool"),
    20_000,
    { changes },
  );
  expect(holds[0]).toBe("rest");
  expect(new Set(holds.slice(1))).toEqual(new Set(["think", "work"]));
  // Changing back and forth does not put the next gesture off for ever.
  expect(played.length).toBeGreaterThan(3);
});

it.each([
  ["waiting", "perk"],
  ["done", "settle"],
  ["failed", "droop"],
] as const)(
  "greets %s with its own %s, over a gesture under way",
  (end, name) => {
    const { played } = watch(() => "thinking", 20_000);
    const under = played.find(({ from }) => from > 1_000);
    if (!under) throw new Error("No gesture to interrupt");
    // The phase is drawn 400 ms after it is reported.
    const reported = under.from + 1 - 400;
    const ended = watch(
      (at) => (at < reported ? "thinking" : end),
      under.from + 1,
      {
        changes: [reported],
      },
    ).played;
    expect(ended.at(-1)).toMatchObject({ name, from: under.from + 1 });
  },
);

it("does not greet twice running when a wait is interrupted", () => {
  const changes = [2_000, 2_600];
  const { played } = watch(
    (at) => (at >= 2_000 && at < 2_600 ? "thinking" : "waiting"),
    20_000,
    { changes },
  );
  expect(played[0]?.name).toBe("perk");
  for (const [index, { name }] of played.entries())
    expect(name).not.toBe(played[index - 1]?.name);
});

it("answers a pointer once and a press always", () => {
  const { played } = watch(() => null, 3_000, {
    touches: [
      [500, "hover"],
      [600, "hover"],
      [700, "press"],
      [800, "press"],
      [900, "hover"],
    ],
  });
  expect(played.slice(0, 3).map(({ name, from }) => [name, from])).toEqual([
    ["hello", 500],
    ["boop", 700],
    ["boop", 800],
  ]);
});

it("falls still when quiet: no gesture, and nothing left to wake for", () => {
  const { played } = watch(() => "idle", 30_400);
  expect(played.every(({ from }) => from <= 30_400)).toBe(true);
  let state = unshownChat;
  let face = chatFace(state, "idle", 0, { still: false });
  for (const at of [400, 30_400, 90_000]) {
    state = face.state;
    face = chatFace(state, "idle", at, { still: false });
  }
  expect(face.performance).toEqual({ hold: "doze" });
  expect(face.wakeAt).toBeNull();
});

it("does not catch up on gestures a hidden page missed", () => {
  const { state } = chatFace(
    chatFace(unshownChat, "thinking", 0, { still: false }).state,
    "thinking",
    400,
    { still: false },
  );
  const shown = chatFace(state, "thinking", 3_600_000, { still: false });
  expect(shown.performance).toBe(state.motion?.performance);
  expect(shown.wakeAt).toBeGreaterThan(3_600_000 + 1_000);
});

it("only holds a pose for a person who asked for less motion", () => {
  for (const phase of phases) {
    const { played, reads } = watch(() => phase, 29_000, {
      still: true,
      touches: [
        [5_000, "hover"],
        [6_000, "press"],
      ],
    });
    expect(played).toEqual([]);
    expect(reads).toBeLessThanOrEqual(4);
  }
  // The same pose is the same object, so the face is not drawn again.
  const first = chatFace(unshownChat, null, 0, { still: true });
  expect(chatFace(first.state, null, 9, { still: true }).performance).toBe(
    first.performance,
  );
  // Allowed again, it starts from a rest.
  const again = chatFace(first.state, null, 1_000, { still: false });
  expect(again.performance.gesture).toBeUndefined();
  expect(again.wakeAt).toBeGreaterThan(1_000);
});
