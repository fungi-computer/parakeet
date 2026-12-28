// @vitest-environment jsdom
import { PassThrough } from "node:stream";
import type {
  CancelResult,
  PromptCommand,
  SendNowCommand,
  SessionMessage,
  SessionPendingPrompt,
} from "@fungi.computer/session-wire";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import {
  buildDurableTimeline,
  buildTimelineTail,
  waitingMessageStatus,
} from "../src/core/build-timeline.js";
import { applySessionFrame } from "../src/core/session-projection.js";
import type { ParakeetToast } from "../src/headless.js";
import { Parakeet } from "../src/parakeet.js";
import type { ParakeetSession } from "../src/session.js";
import {
  accepted,
  commandHandler,
  commandResult,
  noExtension,
  runningFacts,
  sessionFrame,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const prompt: SessionMessage = {
  id: "build",
  commandId: "running-command",
  sequence: 1,
  value: { role: "user", content: "Build it", timestamp: 1 },
};
const call: SessionMessage = {
  id: "call",
  commandId: "running-command",
  sequence: 2,
  value: {
    role: "assistant",
    api: "pi",
    provider: "camel",
    model: "auto",
    content: [
      { type: "toolCall", id: "build-1", name: "execute", arguments: {} },
    ],
    stopReason: "toolUse",
    timestamp: 2,
    usage,
  },
};
const answer = (
  sequence: number,
  text: string,
  continues?: true,
): SessionMessage => ({
  id: `answer-${String(sequence)}`,
  commandId: "running-command",
  sequence,
  ...(continues === true && { continues }),
  value: {
    role: "toolResult",
    toolCallId: "build-1",
    toolName: "execute",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: sequence,
  },
});
const stillRunning = answer(3, "This call is still running", true);
const running = runningFacts();

const tools = (messages: readonly SessionMessage[], activity = running) =>
  buildDurableTimeline(messages, [], activity).items.flatMap((item) =>
    item.kind === "tool_group" ? item.tools : [],
  );

it("shows a command that goes on as working, and its later result on the same row", () => {
  const waiting = tools([prompt, call, stillRunning]);
  expect(waiting).toHaveLength(1);
  expect(waiting[0]).toMatchObject({ status: "running" });
  expect(JSON.stringify(waiting[0])).not.toContain("still running");
  const done = tools([prompt, call, stillRunning, answer(5, "Built")]);
  expect(done).toHaveLength(1);
  expect(done[0]?.id).toBe(waiting[0]?.id);
  expect(done[0]?.status).not.toBe("running");
  expect(JSON.stringify(done[0])).toContain("Built");
});

it("no longer shows the command as working once its run is over", () => {
  const [tool] = tools(
    [prompt, call, stillRunning],
    runningFacts({ queue: { state: "idle" } }),
  );
  expect(tool?.status).not.toBe("running");
});

it("keeps the live output of a command that goes on until its result", () => {
  const live = {
    ...sessionSnapshot({ activity: running, messages: [prompt, call] }),
    toolOutput: [
      {
        toolCallId: "build-1",
        revision: 1,
        tail: "step 1",
        droppedBytes: 0,
        totalBytes: 6,
      },
    ],
  };
  const update = (message: SessionMessage) =>
    sessionFrame({
      kind: "update",
      delivery: "live",
      cursor: `cursor-${String(message.sequence)}`,
      messages: [message],
      terminals: [],
      activity: running,
      pending: { total: 0, prompts: [], hasMore: false },
    });
  const told = applySessionFrame(live, update(stillRunning));
  expect(told.toolOutput).toHaveLength(1);
  expect(
    applySessionFrame(told, update(answer(5, "Built"))).toolOutput,
  ).toEqual([]);
});

const waitingPrompt = (commandId: string): SessionPendingPrompt => ({
  commandId,
  requestId: `request-${commandId}`,
  text: commandId,
  delivery: "steer",
});

it("offers the running Agent only messages a person sent", () => {
  const offers = (runCommandId?: string, sent: readonly string[] = []) =>
    Object.fromEntries(
      buildTimelineTail(
        buildDurableTimeline([]),
        null,
        [
          waitingPrompt("first"),
          waitingPrompt("second"),
          { ...waitingPrompt("from-agent"), meta: { from: "helper" } },
        ],
        [],
        (meta) =>
          meta === undefined
            ? undefined
            : { kind: "agent", id: "helper", name: "Helper" },
        runCommandId,
        new Set(sent),
      ).flatMap((item) =>
        item.kind === "user_message" ? [[item.id, item.sendNow]] : [],
      ),
    );
  expect(offers()).toEqual({
    first: undefined,
    second: undefined,
    "from-agent": undefined,
  });
  expect(offers("running-command")).toEqual({
    first: "offered",
    second: "newest",
    "from-agent": undefined,
  });
  expect(offers("running-command", ["second"])).toMatchObject({
    first: "offered",
    second: "sent",
  });
});

it("names a message queued behind a run Queued, with or without a running command", () => {
  const waits = (
    messages: readonly SessionMessage[],
    activity = runningFacts({ activeTool: "execute" }),
  ) =>
    buildTimelineTail(
      buildDurableTimeline(messages, [], activity),
      null,
      [
        waitingPrompt("steer"),
        { ...waitingPrompt("follow-up"), delivery: "followUp" },
        waitingPrompt("sent"),
      ],
      [],
      undefined,
      "running-command",
      new Set(["sent"]),
    ).flatMap((item) =>
      item.kind === "user_message" ? [waitingMessageStatus(item)] : [],
    );
  const plain = ["Queued", "Sending now…", "Queued"];
  expect(waits([prompt, call])).toEqual(plain);
  // The Agent works on beside the command, or after it: it reads soon.
  expect(waits([prompt, call, stillRunning])).toEqual(plain);
  expect(waits([prompt, call, answer(5, "Built")], running)).toEqual(plain);
  expect(waits([prompt], running)).toEqual(plain);
  // A call of a run that is over answers no more.
  expect(
    waits([prompt, call], runningFacts({ queue: { state: "idle" } })),
  ).toEqual(plain);
});

const roots = new Set<Root>();
afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
    await Promise.resolve();
  });
  roots.clear();
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

const settle = () =>
  act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });

async function open(
  onSendNow: (input: SendNowCommand) => Promise<CancelResult> = (input) =>
    commandResult(input),
) {
  // jsdom has no layout: every row is on screen.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  const prompts = [waitingPrompt("first"), waitingPrompt("second")];
  const snapshot = sessionSnapshot({
    activity: running,
    messages: [prompt],
    pending: { total: 2, prompts, hasMore: false },
  });
  const send = vi.fn((input: PromptCommand) =>
    Promise.resolve(accepted(`owner-${input.text}`)),
  );
  const sendNow = vi.fn(onSendNow);
  const session: ParakeetSession = {
    address: "test://send-now",
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    extension: noExtension,
    command: commandHandler(
      send,
      undefined,
      undefined,
      undefined,
      undefined,
      sendNow,
    ),
    read: () => Promise.resolve(snapshot),
    watch: () => {
      const changes = new PassThrough({ objectMode: true });
      return Promise.resolve({
        snapshot,
        changes,
        close: () => {
          changes.end();
          return Promise.resolve();
        },
      });
    },
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  const toasts: ParakeetToast[] = [];
  act(() => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Parakeet
          session={session}
          onToast={(toast) => {
            toasts.push(toast);
          }}
        />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await settle();
    expect(container.textContent).toContain("second");
  });
  const composer = container.querySelector("textarea");
  if (composer === null) throw new Error("No composer");
  const ctrlEnter = async () => {
    act(() => {
      composer.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          key: "Enter",
        }),
      );
    });
    await settle();
    await settle();
  };
  const type = async (text: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )?.set?.call(composer, text);
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
  };
  return { container, ctrlEnter, send, sendNow, toasts, type };
}

const sentIds = (view: Awaited<ReturnType<typeof open>>) =>
  view.sendNow.mock.calls.map(([input]) => input.commandId);

it("Ctrl+Enter in an empty composer sends the newest waiting message now", async () => {
  const view = await open();
  expect(
    view.container.textContent.split(
      "Queued · Ctrl+Enter sends now · Up to edit",
    ),
  ).toHaveLength(2);
  await view.ctrlEnter();
  expect(sentIds(view)).toEqual(["second"]);
  expect(view.container.textContent).toContain("Sending now…");
  expect(view.send).not.toHaveBeenCalled();
});

it("each waiting message has a Send now button beside Cancel", async () => {
  const view = await open();
  const buttons = view.container.querySelectorAll<HTMLButtonElement>(
    'button[aria-label="Send queued message now"]',
  );
  expect(buttons).toHaveLength(2);
  act(() => {
    buttons[0]?.click();
  });
  await settle();
  expect(sentIds(view)).toEqual(["first"]);
});

it("Ctrl+Enter with text sends that text and has it read now", async () => {
  const view = await open();
  await view.type("Stop and look");
  await view.ctrlEnter();
  expect(view.send.mock.calls[0]?.[0]).toMatchObject({
    text: "Stop and look",
    delivery: "steer",
  });
  expect(sentIds(view)).toEqual(["owner-Stop and look"]);
});

it("offers the message again and says why when it could not be sent now", async () => {
  const view = await open(() => Promise.reject(new Error("Connection lost")));
  await view.ctrlEnter();
  expect(view.toasts).toHaveLength(1);
  expect(view.toasts[0]).toMatchObject({ variant: "error" });
  expect(view.toasts[0]?.message).toContain("still waits its turn");
  expect(view.container.textContent).toContain("Ctrl+Enter sends now");
});

it("lets only a message that waits for something else say so", () => {
  const admission = {
    requestId: "request-sent",
    content: "sent",
    delivery: "steer" as const,
  };
  const waiting = (
    queued: readonly SessionPendingPrompt[],
    admissions: Parameters<typeof buildTimelineTail>[3] = [],
    runCommandId?: string,
    agentOccupied = false,
  ) =>
    buildTimelineTail(
      buildDurableTimeline([]),
      null,
      queued,
      admissions,
      undefined,
      runCommandId,
      new Set(),
      agentOccupied,
    ).map((item) => item.kind === "user_message" && item.waits === true);
  // On its way to a free Agent, at every step until its own run reads it.
  expect(waiting([], [{ ...admission, status: "admitting" }])).toEqual([false]);
  expect(
    waiting([], [{ ...admission, status: "accepted", commandId: "sent" }]),
  ).toEqual([false]);
  expect(waiting([waitingPrompt("sent")])).toEqual([false]);
  expect(waiting([waitingPrompt("sent")], [], "sent")).toEqual([false]);
  // Held queued by the owner with nothing to wait behind, it says so only late.
  expect(
    buildTimelineTail(buildDurableTimeline([]), null, [waitingPrompt("sent")]),
  ).toMatchObject([{ waits: "late" }]);
  // Behind an earlier message, a running turn, other work or a lost connection.
  expect(waiting([waitingPrompt("one"), waitingPrompt("two")])).toEqual([
    false,
    true,
  ]);
  expect(
    waiting([], [{ ...admission, status: "admitting" }], "running-command"),
  ).toEqual([true]);
  expect(waiting([waitingPrompt("sent")], [], "running-command")).toEqual([
    true,
  ]);
  expect(waiting([waitingPrompt("sent")], [], undefined, true)).toEqual([true]);
  expect(waiting([], [{ ...admission, status: "queued-local" }])).toEqual([
    true,
  ]);
});
