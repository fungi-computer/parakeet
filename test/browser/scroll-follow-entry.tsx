import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SessionFrame } from "@fungi.computer/session-wire";
import { sessionHeartbeatIntervalMs } from "@fungi.computer/session-wire/session-liveness";
import { createRoot } from "react-dom/client";
import { Parakeet } from "../../src/parakeet.js";
import type { ParakeetSession } from "../../src/session.js";
import {
  commandHandler,
  commandResult,
  noExtension,
  runningFacts,
  sessionFrame,
  sessionSnapshot,
} from "../fixtures/session.fixture.js";

// A long chat whose answer keeps streaming while the proof reads it.
const root = document.getElementById("root");
if (root === null) throw new Error("scroll fixture root is missing");

const queued: SessionFrame[] = [];
let waiting: ((result: IteratorResult<SessionFrame>) => void) | undefined;
function push(frame: SessionFrame): void {
  if (waiting === undefined) queued.push(frame);
  else {
    waiting({ done: false, value: frame });
    waiting = undefined;
  }
}
const next = () =>
  new Promise<IteratorResult<SessionFrame>>((resolve) => {
    const frame = queued.shift();
    if (frame === undefined) waiting = resolve;
    else resolve({ done: false, value: frame });
  });
setInterval(() => {
  push({ kind: "heartbeat" });
}, sessionHeartbeatIntervalMs);

// `?long` is a chat of a few hundred rows, many taller than the window.
const long = globalThis.location.search === "?long";
const rows = long ? 300 : 60;
const snapshot = sessionSnapshot({
  sessionId: "scroll-follow",
  activity: runningFacts(),
  messages: Array.from({ length: rows }, (_, index) => ({
    id: `row-${String(index)}`,
    sequence: index + 1,
    commandId: `command-${String(index)}`,
    value: {
      role: "user" as const,
      // Rows differ in height, so an estimate is wrong in both directions.
      content: `Message ${String(index)}. ${"A sentence that wraps in a narrow window. ".repeat((index % 5) * (long ? 20 : 1))}`,
      timestamp: index + 1,
    },
  })),
});
const session: ParakeetSession = {
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  address: "test://parakeet/scroll-follow",
  command: commandHandler(commandResult),
  extension: noExtension,
  read: () => Promise.resolve(snapshot),
  watch: () =>
    Promise.resolve({
      snapshot,
      changes: { [Symbol.asyncIterator]: () => ({ next }) },
      close: () => Promise.resolve(),
    }),
};

let written = 0;
let revision = 0;
let sequence = rows;
function stream(): void {
  revision += 1;
  const append = `Line ${String(revision)} of an answer that is still being written.\n\n`;
  push(
    sessionFrame({
      kind: "progress",
      status: "streaming",
      progress: {
        messageId: "answer",
        revision,
        text: { offset: written, append },
        thinking: { offset: 0, append: "" },
      },
    }),
  );
  written += append.length;
  if (revision % 10 !== 0) return;
  // Now and then a short row arrives too: shorter than its estimate.
  sequence += 1;
  push(
    sessionFrame({
      kind: "update",
      delivery: "live",
      cursor: `cursor-${String(sequence)}`,
      messages: [
        {
          id: `row-${String(sequence)}`,
          sequence,
          commandId: `command-${String(sequence)}`,
          value: { role: "user", content: "Ok.", timestamp: sequence },
        },
      ],
      terminals: [],
      pending: { total: 0, prompts: [], hasMore: false },
      status: "streaming",
    }),
  );
}
let timer: ReturnType<typeof setInterval> | undefined;
Object.assign(window, {
  __scrollProof: {
    start: () => {
      timer ??= setInterval(stream, 40);
    },
    stop: () => {
      clearInterval(timer);
      timer = undefined;
    },
  },
});

createRoot(root).render(
  <QueryClientProvider client={new QueryClient()}>
    <Parakeet session={session} />
  </QueryClientProvider>,
);
