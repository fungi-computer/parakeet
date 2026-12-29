// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { TimelineItem } from "../src/components/TimelineItem.js";
import { Parakeet } from "../src/parakeet.js";
import type { ParakeetSession } from "../src/session.js";
import type { TimelineItem as TimelineRow } from "../src/store/types.js";
import {
  commandHandler,
  commandResult,
  noExtension,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** The stylesheet's own selectors that draw a coral start border. */
const railSelectors = [
  ...readFileSync(join(import.meta.dirname, "../src/styles.css"), "utf8")
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .matchAll(/([^{}]+)\{([^{}]*)\}/gu),
].flatMap(([, selector = "", body = ""]) =>
  /border-(?:left|inline-start)[^;]*--color-primary/u.test(body)
    ? [selector.trim()]
    : [],
);

function railed(element: HTMLElement): boolean {
  return (
    element.style.borderLeft.includes("--color-primary") ||
    railSelectors.some((selector) => element.matches(selector))
  );
}

function rails(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>("*")].filter(railed);
}

const usage = {
  input: 1,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 2,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function prompt(sequence: number, content: string) {
  return {
    id: `user-${String(sequence)}`,
    commandId: null,
    sequence,
    value: { role: "user" as const, content, timestamp: sequence },
  };
}

function reply(sequence: number, text: string, calls: readonly string[] = []) {
  return {
    id: `assistant-${String(sequence)}`,
    commandId: null,
    sequence,
    value: {
      role: "assistant" as const,
      api: "pi",
      provider: "camel",
      model: "auto",
      content: [
        ...(text === "" ? [] : [{ type: "text" as const, text }]),
        ...calls.map((id) => ({
          type: "toolCall" as const,
          id,
          name: "code",
          arguments: { code: "return 1" },
        })),
      ],
      stopReason: calls.length > 0 ? ("toolUse" as const) : ("stop" as const),
      timestamp: sequence,
      usage,
    },
  };
}

function result(sequence: number, id: string) {
  return {
    id: `result-${id}`,
    commandId: null,
    sequence,
    value: {
      role: "toolResult" as const,
      toolCallId: id,
      toolName: "code",
      content: [{ type: "text" as const, text: "1" }],
      isError: false,
      timestamp: sequence,
    },
  };
}

it("draws the rail on user messages and on nothing else in a conversation", async () => {
  // JSDOM has no layout; keep the real virtualizer's visible range measurable.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  const snapshot = sessionSnapshot({
    messages: [
      prompt(1, "First question"),
      prompt(2, "Second question"),
      reply(3, "", ["one", "two"]),
      result(4, "one"),
      result(5, "two"),
      reply(6, "Agent answer"),
      prompt(7, "Third question"),
      reply(8, "", ["three"]),
      result(9, "three"),
    ],
    pending: {
      total: 1,
      prompts: [
        {
          commandId: "queued-1",
          requestId: "request-1",
          text: "Queued question",
          delivery: "followUp" as const,
        },
      ],
      hasMore: false,
    },
    status: "thinking",
  });
  const session: ParakeetSession = {
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    address: "test://parakeet/user-rail",
    command: commandHandler(commandResult),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    watch: () =>
      Promise.resolve({
        snapshot,
        changes: {
          [Symbol.asyncIterator]: () => ({
            next: () => new Promise<never>(() => undefined),
          }),
        },
        close: () => Promise.resolve(),
      }),
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient();
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Parakeet
          session={session}
          renderToolActions={() => <div data-approval>Approve?</div>}
        />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(container.textContent).toContain("Queued question");
  });
  const groups = container.querySelectorAll(
    '[data-parakeet-entry="tool_group"]',
  );
  expect(groups).toHaveLength(2);
  expect(container.textContent).toContain("Agent answer");

  // A queued message is the person's own, so it keeps its rail.
  expect(
    rails(container).map((element) => element.getAttribute("data-speaker")),
  ).toEqual(["user", "user", "user", "user"]);
  act(() => {
    root.unmount();
  });
  client.clear();
});

it("draws no rail on system lines, notices, other Agents' messages or approvals", () => {
  const rows: readonly TimelineRow[] = [
    {
      id: "system",
      kind: "user_message",
      status: "confirmed",
      text: "The goal is done",
      outcome: "system",
    },
    {
      id: "agent",
      kind: "user_message",
      status: "confirmed",
      text: "A report",
      author: { kind: "agent", id: "scout", name: "Scout" },
    },
    {
      id: "divider",
      kind: "compaction_divider",
      tokensBefore: 1_000,
      tokensAfter: null,
      at: 1,
    },
    {
      id: "notice",
      kind: "compaction_notice",
      trigger: "manual",
      result: "failed",
      diagnostic: null,
      at: 2,
    },
  ];
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      rows.map((item) => (
        <div data-parakeet-entry={item.kind} key={item.id}>
          <TimelineItem item={item} />
        </div>
      )),
    );
  });
  expect(container.textContent).toContain("A report");
  expect(rails(container)).toEqual([]);
  act(() => {
    root.unmount();
  });
});
