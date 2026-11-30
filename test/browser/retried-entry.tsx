import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { z } from "zod";

import { Parakeet } from "../../src/parakeet.js";
import type { SessionFrame } from "@fungi.computer/shiitake/client";
import type { ParakeetSession } from "../../src/session.js";
import {
  commandHandler,
  commandResult,
  runningFacts,
  sessionFrame,
  sessionSnapshot,
} from "../fixtures/session.fixture.js";

const host = document.querySelector<HTMLElement>("#root");
if (host === null) throw new Error("retried fixture root is missing");

// One failed call, in three moments: a turn still running after it, a turn
// that recovered, and a turn that ended on the failure.
// "flow" is one page that changes in place (the turn runs, then ends, then a
// second turn runs); "later" is a failure retried in a later group, after text.
const scene = z
  .enum(["flow", "later"])
  .catch("flow")
  .parse(new URLSearchParams(globalThis.location.search).get("scene"));

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const reason =
  "Invalid operation input: Question header must be at most 12 characters.";
const call = (id: string, code: string) => ({
  type: "toolCall" as const,
  id,
  name: "execute",
  arguments: { code },
});
const assistant = (
  id: string,
  sequence: number,
  content: ReturnType<typeof call>[] | { type: "text"; text: string }[],
  stopReason: "toolUse" | "stop",
) => ({
  id,
  commandId: "c1",
  sequence,
  value: {
    role: "assistant" as const,
    api: "pi",
    provider: "faux",
    model: "faux",
    content,
    stopReason,
    timestamp: sequence,
    usage,
  },
});
const result = (
  id: string,
  sequence: number,
  toolCallId: string,
  text: string,
  isError: boolean,
) => ({
  id,
  commandId: null,
  sequence,
  value: {
    role: "toolResult" as const,
    toolCallId,
    toolName: "execute",
    content: [{ type: "text" as const, text }],
    isError,
    timestamp: sequence,
  },
});

const userMessage = (
  id: string,
  command: string,
  sequence: number,
  text: string,
) => ({
  id,
  commandId: command,
  sequence,
  value: { role: "user" as const, content: text, timestamp: sequence },
});
const failedTurn = (command: string, base: number, header: string) => [
  userMessage(`user-${command}`, command, base, "Set me up"),
  {
    ...assistant(
      `a-${command}`,
      base + 1,
      [
        call(
          `t-${command}`,
          `return await env.question.ask({questions:[{header:"${header}"}]});`,
        ),
      ],
      "toolUse",
    ),
    commandId: command,
  },
  { ...result(`r-${command}`, base + 2, `t-${command}`, reason, true) },
];
const laterGroup = [
  ...failedTurn("c1", 1, "Getting started"),
  {
    ...assistant(
      "a-text",
      4,
      [{ type: "text" as const, text: "Let me try another way." }],
      "toolUse",
    ),
    commandId: "c1",
  },
  {
    ...assistant("a-retry", 5, [call("t-retry", "return 1;")], "toolUse"),
    commandId: "c1",
  },
  result("r-retry", 6, "t-retry", "1", false),
  {
    ...assistant(
      "a-end",
      7,
      [{ type: "text" as const, text: "Done." }],
      "stop",
    ),
    commandId: "c1",
  },
];
const messages =
  scene === "later" ? laterGroup : failedTurn("c1", 1, "Getting started");

const snapshot = sessionSnapshot({
  messages,
  ...(scene === "later"
    ? {
        status: "idle" as const,
        terminals: [{ commandId: "c1", outcome: "completed" as const }],
      }
    : { status: "thinking" as const }),
});
const waiting: ((result: IteratorResult<SessionFrame>) => void)[] = [];
const queued: SessionFrame[] = [];
const changes: AsyncIterable<SessionFrame> = {
  [Symbol.asyncIterator]: () => ({
    next: () => {
      const frame = queued.shift();
      return frame === undefined
        ? new Promise((resolve) => waiting.push(resolve))
        : Promise.resolve({ done: false, value: frame });
    },
    return: () => Promise.resolve({ done: true, value: undefined }),
  }),
};
const push = (
  status: "idle" | "thinking",
  newMessages: typeof messages,
  terminals: { commandId: string; outcome: "completed" }[],
  prompts: {
    commandId: string;
    requestId: string;
    text: string;
    delivery: "followUp" | "steer";
  }[] = [],
) => {
  const frame = sessionFrame({
    kind: "update",
    delivery: "live",
    cursor: null,
    messages: newMessages,
    terminals,
    status,
    pending: { total: prompts.length, prompts, hasMore: false },
  });
  const resolve = waiting.shift();
  if (resolve === undefined) queued.push(frame);
  else resolve({ done: false, value: frame });
};
// While the Agent is still working the person types a follow-up, then a steer:
// sends that are queued, not delivered, and so not yet a new turn.
Reflect.set(globalThis, "queueSends", () => {
  push(
    "thinking",
    [],
    [],
    [
      {
        commandId: "q1",
        requestId: "request-q1",
        text: "also check the logs",
        delivery: "followUp",
      },
      {
        commandId: "q2",
        requestId: "request-q2",
        text: "and be quick",
        delivery: "steer",
      },
    ],
  );
});
// A steer is delivered into the run in progress, then the Agent's reply to it
// streams: live progress, which names no run of its own.
Reflect.set(globalThis, "steerThenStream", () => {
  const running = runningFacts({
    queue: { state: "running", commandId: "c1" },
  });
  const steer = sessionFrame({
    kind: "update",
    delivery: "live",
    cursor: null,
    messages: [userMessage("user-st", "cst", 20, "keep going")],
    terminals: [],
    activity: running,
    pending: { total: 0, prompts: [], hasMore: false },
  });
  const progress = sessionFrame({
    kind: "progress",
    activity: running,
    progress: {
      messageId: "a-st",
      revision: 1,
      text: { offset: 0, append: "Carrying on with that." },
      thinking: { offset: 0, append: "" },
    },
  });
  for (const frame of [steer, progress]) {
    const resolve = waiting.shift();
    if (resolve === undefined) queued.push(frame);
    else resolve({ done: false, value: frame });
  }
});
// After the turn ended, the person sends a new message and the Agent's reply
// streams as live progress: a new run (c3), named by the running queue entry.
Reflect.set(globalThis, "newTurnStreaming", () => {
  const running = runningFacts({
    queue: { state: "running", commandId: "c3" },
  });
  const sent = sessionFrame({
    kind: "update",
    delivery: "live",
    cursor: null,
    messages: [userMessage("user-c3", "c3", 30, "Once more please")],
    terminals: [],
    activity: running,
    pending: { total: 0, prompts: [], hasMore: false },
  });
  const progress = sessionFrame({
    kind: "progress",
    activity: running,
    progress: {
      messageId: "a-c3",
      revision: 1,
      text: { offset: 0, append: "Starting over." },
      thinking: { offset: 0, append: "" },
    },
  });
  for (const frame of [sent, progress]) {
    const resolve = waiting.shift();
    if (resolve === undefined) queued.push(frame);
    else resolve({ done: false, value: frame });
  }
});
// The turn ends on the failure; then the person sends again and a second turn runs.
Reflect.set(globalThis, "endTurn", () => {
  push("idle", [], [{ commandId: "c1", outcome: "completed" }]);
});
Reflect.set(globalThis, "secondTurn", () => {
  push(
    "thinking",
    [
      userMessage("user-c2", "c2", 10, "Again please"),
      {
        ...assistant("a-c2", 11, [call("t-c2", "return 2;")], "toolUse"),
        commandId: "c2",
      },
    ],
    [],
  );
});

const session: ParakeetSession = {
  address: `test://retried/${scene}`,
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  command: commandHandler(commandResult),
  extension: () => ({ call: () => Promise.resolve({ type: "done" }) }),
  read: () => Promise.resolve(snapshot),
  watch: () =>
    Promise.resolve({
      snapshot,
      changes,
      close: () => Promise.resolve(),
    }),
};

createRoot(host).render(
  <QueryClientProvider client={new QueryClient()}>
    <Parakeet session={session} />
  </QueryClientProvider>,
);
