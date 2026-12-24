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
// `?paged` is a finished chat whose older rows are read page by page.
const paged = globalThis.location.search === "?paged";
const rows = long || paged ? 300 : 60;
const messages = Array.from({ length: rows }, (_, index) => ({
  id: `row-${String(index)}`,
  sequence: index + 1,
  commandId: `command-${String(index)}`,
  value: {
    role: "user" as const,
    // Rows differ in height, so an estimate is wrong in both directions.
    content: `Message ${String(index)}. ${"A sentence that wraps in a narrow window. ".repeat((index % 5) * (long ? 20 : 1))}`,
    timestamp: index + 1,
  },
}));
const pageOf = (end: number, limit: number) => {
  const start = paged ? Math.max(0, end - limit) : 0;
  return sessionSnapshot({
    sessionId: "scroll-follow",
    activity: paged ? undefined : runningFacts(),
    cursor: `seq-${String(end)}`,
    hasMore: start > 0,
    oldestCursor: start > 0 ? `seq-${String(start + 1)}` : null,
    messages: messages.slice(start, end),
  });
};
const snapshot = pageOf(rows, 50);
const session: ParakeetSession = {
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  address: "test://parakeet/scroll-follow",
  command: commandHandler(commandResult),
  extension: noExtension,
  read: ({ before, limit = 100 } = {}) =>
    Promise.resolve(
      before === undefined
        ? snapshot
        : pageOf(Number(before.slice(4)) - 1, limit),
    ),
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
    arrive: () => {
      push(
        sessionFrame({
          kind: "update",
          delivery: "live",
          cursor: "cursor-arrived",
          messages: Array.from({ length: 30 }, (_, index) => {
            const at = rows + index + 1;
            return {
              id: `row-${String(at)}`,
              sequence: at,
              commandId: `command-${String(at)}`,
              value: {
                role: "user" as const,
                content: `Arrived ${String(index)}. ${"A sentence that wraps in a narrow window. ".repeat((index % 5) * 3)}`,
                timestamp: at,
              },
            };
          }),
          terminals: [],
          pending: { total: 0, prompts: [], hasMore: false },
          status: "idle",
        }),
      );
    },
    reopen: () => {
      opened += 1;
      render();
    },
  },
});

// Opening the chat again finds its messages already read, so the list starts
// with all of its rows, as it does behind an App's own loading state.
const queryClient = new QueryClient();
const mounted = createRoot(root);
let opened = 0;
function render(): void {
  mounted.render(
    <QueryClientProvider client={queryClient}>
      <Parakeet key={opened} session={session} />
    </QueryClientProvider>,
  );
}
render();
