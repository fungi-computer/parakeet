/**
 * When a face makes which small gesture: the pose it is in goes in, the
 * performance to draw now comes out. It holds no timer and reads no clock, so
 * the same states and times always give the same gestures.
 */
import {
  gestureDurationMs,
  type FaceGestureName,
  type FaceHoldName,
  type FacePerformance,
} from "@fungi.computer/sprite-zdog/performance";

/** A gesture, and how often it is picked against its neighbours. */
type Weighted = readonly [name: FaceGestureName, weight: number];
type Manner = Readonly<{
  hold: FaceHoldName;
  /** Played once, when the manner begins. */
  arrival?: FaceGestureName;
  /** Picked from while it lasts, with this much rest between. */
  repertoire?: Readonly<{
    gestures: readonly [Weighted, Weighted, ...Weighted[]];
    restMs: readonly [least: number, most: number];
    /** Long work calms down: its rests double over the first two minutes. */
    calms?: true;
  }>;
}>;

const manners = {
  resting: {
    hold: "rest",
    repertoire: {
      gestures: [
        ["blink", 5],
        ["glance", 2],
        ["tilt", 1],
      ],
      restMs: [3_200, 7_600],
    },
  },
  reading: {
    hold: "attend",
    repertoire: {
      gestures: [
        ["blink", 2],
        ["nod", 1],
      ],
      restMs: [2_600, 5_200],
    },
  },
  thinking: {
    hold: "think",
    repertoire: {
      gestures: [
        ["ponder", 3],
        ["blink", 3],
        ["glance", 2],
        ["tilt", 1],
        ["wiggle", 1],
      ],
      restMs: [1_200, 3_200],
      calms: true,
    },
  },
  doing: {
    hold: "work",
    repertoire: {
      gestures: [
        ["nod", 3],
        ["blink", 3],
        ["glance", 2],
        ["wiggle", 2],
      ],
      restMs: [1_200, 3_200],
      calms: true,
    },
  },
  talking: {
    hold: "talk",
    repertoire: {
      gestures: [
        ["murmur", 6],
        ["blink", 2],
        ["nod", 1],
      ],
      restMs: [500, 1_300],
    },
  },
  asking: {
    hold: "need",
    arrival: "perk",
    repertoire: {
      gestures: [
        ["perk", 2],
        ["blink", 2],
        ["glance", 1],
      ],
      restMs: [6_000, 10_000],
    },
  },
  pleased: { hold: "rest", arrival: "settle" },
  sorry: {
    hold: "low",
    arrival: "droop",
    repertoire: {
      gestures: [
        ["blink", 3],
        ["glance", 1],
      ],
      restMs: [5_000, 9_000],
    },
  },
  dozing: { hold: "doze" },
} as const satisfies Readonly<Record<string, Manner>>;

/** How a face carries itself: its pose, and the gestures that go with it. */
export type FaceManner = keyof typeof manners;

/** What a person did to the face. */
export type FaceTouch = "hover" | "press";
const answers = { hover: "hello", press: "boop" } as const;

/** A gesture whose moment passed this long ago, on a hidden page, is dropped. */
const MISSED_MS = 1_000;
const CALM_MS = 120_000;

/** What the face is playing, and what comes next. */
export type FaceMotion = Readonly<{
  manner: FaceManner;
  since: number;
  /** Compared by identity: a new object is a new gesture. */
  performance: FacePerformance;
  /** The last gesture, and when it ends. */
  last: FaceGestureName | null;
  busyUntil: number;
  /** When the next gesture starts; null while none will. */
  next: number | null;
  draws: number;
}>;

/** A number from 0 up to 1 for each draw (mulberry32), the same every time. */
function chance(draws: number): number {
  let bits = Math.imul(draws + 1, 0x6d2b79f5);
  bits = Math.imul(bits ^ (bits >>> 15), bits | 1);
  bits ^= bits + Math.imul(bits ^ (bits >>> 7), bits | 61);
  return ((bits ^ (bits >>> 14)) >>> 0) / 2 ** 32;
}

const mannerOf = (name: FaceManner): Manner => manners[name];

function nextAfter(motion: FaceMotion, from: number): FaceMotion {
  const { repertoire } = mannerOf(motion.manner);
  if (!repertoire) return { ...motion, next: null };
  const [least, most] = repertoire.restMs;
  const calm = repertoire.calms
    ? 1 + Math.min(1, (from - motion.since) / CALM_MS)
    : 1;
  const rest = least + chance(motion.draws) * (most - least);
  return { ...motion, next: from + rest * calm, draws: motion.draws + 1 };
}

function play(
  motion: FaceMotion,
  name: FaceGestureName,
  now: number,
): FaceMotion {
  const busyUntil = now + gestureDurationMs(name);
  return nextAfter(
    {
      ...motion,
      performance: {
        hold: mannerOf(motion.manner).hold,
        gesture: { name, mirror: chance(motion.draws) < 0.5 },
      },
      last: name,
      busyUntil,
      draws: motion.draws + 1,
    },
    busyUntil,
  );
}

/** One of the manner's gestures by weight, never the last one again. */
function pick(motion: FaceMotion): FaceGestureName | null {
  const choices = (mannerOf(motion.manner).repertoire?.gestures ?? []).filter(
    ([name]) => name !== motion.last,
  );
  let left =
    chance(motion.draws) * choices.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [name, weight] of choices) {
    left -= weight;
    if (left < 0) return name;
  }
  return null;
}

/** Take up a manner. A gesture still playing finishes, unless one arrives. */
function takeUp(
  before: FaceMotion | null,
  manner: FaceManner,
  now: number,
): FaceMotion {
  const { hold, arrival, repertoire } = mannerOf(manner);
  const samePose = before?.performance.hold === hold;
  // Thinking and doing alternate within one turn; both are the same work.
  const sameWork =
    before && repertoire?.calms && mannerOf(before.manner).repertoire?.calms;
  const motion: FaceMotion = {
    manner,
    since: sameWork ? before.since : now,
    performance: before && samePose ? before.performance : { hold },
    last: before?.last ?? null,
    busyUntil: before?.busyUntil ?? now,
    next: null,
    draws: before?.draws ?? Math.trunc(now) % 2 ** 31,
  };
  // The pose alone greets again, when that greeting was the last thing seen.
  if (arrival && arrival !== motion.last) return play(motion, arrival, now);
  const fresh = nextAfter(motion, Math.max(now, motion.busyUntil));
  // Quick changes of manner must not put the next gesture off for ever.
  return before?.next != null && fresh.next !== null
    ? { ...fresh, next: Math.min(before.next, fresh.next) }
    : fresh;
}

/**
 * The motion at `now`. One gesture plays at a time: the face's own wait for
 * the last to end, while an arrival or a person's touch takes over from it.
 * `still` holds the pose alone, for a person who asked for less motion.
 */
export function faceMotion(
  before: FaceMotion | null,
  manner: FaceManner,
  now: number,
  options: Readonly<{ still: boolean; touch?: FaceTouch | undefined }>,
): FaceMotion {
  if (options.still) {
    const { hold } = mannerOf(manner);
    const { performance } = before ?? {};
    return {
      manner,
      since: now,
      performance:
        performance?.hold === hold && !performance.gesture
          ? performance
          : { hold },
      last: null,
      busyUntil: now,
      next: null,
      draws: before?.draws ?? 0,
    };
  }
  let motion = before?.manner === manner ? before : takeUp(before, manner, now);
  const { touch } = options;
  if (touch) {
    const answering =
      now < motion.busyUntil &&
      (motion.last === "hello" || motion.last === "boop");
    // Passing over the face again and again is one hello.
    if (touch === "press" || !answering)
      return play(motion, answers[touch], now);
  }
  if (motion.next === null) {
    // Motion was just allowed again: start from a rest.
    return motion.manner === before?.manner && mannerOf(manner).repertoire
      ? nextAfter(motion, now)
      : motion;
  }
  if (now < motion.next) return motion;
  if (now > motion.next + MISSED_MS) return nextAfter(motion, now);
  const name = pick(motion);
  motion = { ...motion, draws: motion.draws + 1 };
  return name === null ? nextAfter(motion, now) : play(motion, name, now);
}
