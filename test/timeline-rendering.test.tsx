import type { SessionMessage } from "@fungi.computer/session-wire";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SessionFrame } from "@fungi.computer/session-wire";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { TimelineItem } from "../src/components/TimelineItem.js";
import {
  initialToolDisclosure,
  toggleDisclosure,
  toolGroup,
} from "../src/core/tool-groups.js";
import * as highlighting from "@fungi.computer/caps/lib/tanstack-highlight";
import { Parakeet } from "../src/parakeet.js";
import type { ParakeetSession } from "../src/session.js";
import type {
  TimelineItem as ParakeetTimelineRow,
  ToolItem,
} from "../src/store/types.js";
import {
  commandHandler,
  commandResult,
  noExtension,
  sessionFrame,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

const roots = new Set<Root>();
const clients = new Set<QueryClient>();

afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
    await Promise.resolve();
  });
  for (const client of clients) client.clear();
  roots.clear();
  clients.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  return { container, root };
}

it.each([false, true])(
  "shows collision suffixes only in an opted-in member view (visitor=%s)",
  async (visitor) => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
    const messages = ["user_ada_one", "user_ada_two"].map((id, index) => ({
      id,
      sequence: index + 1,
      commandId: null,
      meta: { author: { id, name: "Ada" } },
      value: {
        role: "user" as const,
        content: "A reply",
        timestamp: index + 1,
      },
    }));
    const snapshot = sessionSnapshot({
      messages: messages.slice(0, 1),
      status: "idle",
    });
    let receive: ((result: IteratorResult<SessionFrame>) => void) | undefined;
    const session: ParakeetSession = {
      latestPending: () => Promise.resolve(null),
      withdraw: () => Promise.resolve({ status: "unknown" }),
      address: "test://parakeet/author-labels",
      command: commandHandler(commandResult),
      extension: noExtension,
      read: () => Promise.resolve(snapshot),
      watch: () =>
        Promise.resolve({
          snapshot,
          changes: {
            [Symbol.asyncIterator]: () => ({
              next: () =>
                new Promise((resolve) => {
                  receive = resolve;
                }),
            }),
          },
          close: () => {
            receive?.({ done: true, value: undefined });
            return Promise.resolve();
          },
        }),
    };
    const client = new QueryClient();
    clients.add(client);
    const { container, root } = mount();
    await settle(() => {
      root.render(
        <QueryClientProvider client={client}>
          <Parakeet
            session={session}
            authorOf={readAuthor}
            disambiguateAuthors
            visitor={visitor ? { agentName: "Front Desk" } : undefined}
          />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await settle();
      expect(
        [...container.querySelectorAll("[data-author]")].map(
          (element) => element.textContent,
        ),
      ).toEqual(["Ada"]);
      expect(receive).toBeDefined();
    });
    await settle(() =>
      receive?.({
        done: false,
        value: {
          ...snapshot,
          kind: "update",
          delivery: "live",
          cursor: "cursor-two",
          messages: messages.slice(1),
        },
      }),
    );
    await vi.waitFor(async () => {
      await settle();
      expect(
        [...container.querySelectorAll("[data-author]")].map(
          (element) => element.textContent,
        ),
      ).toEqual(visitor ? ["Ada", "Ada"] : ["Ada · da_one", "Ada · da_two"]);
    });
  },
);

it("hides the prompt author line while one human wrote every prompt, and shows it once a second writes", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  const prompt = (who: string, author: string, sequence: number) => ({
    id: `message-${String(sequence)}`,
    sequence,
    commandId: null,
    meta: { author: { id: `member:${who}`, name: author } },
    value: { role: "user" as const, content: "Hi", timestamp: sequence },
  });
  async function authorLines(messages: ReturnType<typeof prompt>[]) {
    const snapshot = sessionSnapshot({ messages, status: "idle" });
    const session: ParakeetSession = {
      latestPending: () => Promise.resolve(null),
      withdraw: () => Promise.resolve({ status: "unknown" }),
      address: "test://parakeet/sole-author",
      command: commandHandler(commandResult),
      extension: noExtension,
      read: () => Promise.resolve(snapshot),
      watch: () =>
        Promise.resolve({
          snapshot,
          changes: {
            [Symbol.asyncIterator]: () => ({
              next: () =>
                new Promise<IteratorResult<SessionFrame>>(() => undefined),
            }),
          },
          close: () => Promise.resolve(),
        }),
    };
    const client = new QueryClient();
    clients.add(client);
    const { container, root } = mount();
    await settle(() => {
      root.render(
        <QueryClientProvider client={client}>
          <Parakeet session={session} authorOf={readAuthor} hideSoleAuthor />
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await settle();
      expect(container.textContent).toContain("Hi");
    });
    return [...container.querySelectorAll("[data-author]")].map(
      (element) => element.textContent,
    );
  }
  expect(
    await authorLines([prompt("ada", "Ada", 1), prompt("ada", "Ada", 2)]),
  ).toEqual([]);
  expect(
    await authorLines([prompt("ada", "Ada", 1), prompt("grace", "Grace", 2)]),
  ).toEqual(["Ada", "Grace"]);
});

const AuthorMeta = Schema.Struct({
  author: Schema.Struct({ id: Schema.String, name: Schema.String }),
});

/** The host's reading of its own metadata, as a Hub-backed app supplies it. */
function readAuthor(meta: SessionMessage["meta"]) {
  const decoded = Schema.decodeUnknownOption(AuthorMeta)(meta);
  return Option.isSome(decoded) ? decoded.value.author : undefined;
}

async function settle(operation?: () => void) {
  await act(async () => {
    operation?.();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

it("updates the live tail without rehighlighting settled messages or rescanning history", async () => {
  // JSDOM has no layout; keep the real virtualizer's visible range measurable.
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  const highlight = vi.spyOn(highlighting, "highlightMarkdownCode");
  const snapshot = sessionSnapshot({
    messages: [
      {
        id: "settled",
        commandId: "first-command",
        sequence: 1,
        value: {
          role: "user",
          content: "```js\nconst settled = true;\n```",
          timestamp: 1,
        },
      },
    ],
    status: "thinking",
  });
  const historyIterations = vi.spyOn(snapshot.messages, Symbol.iterator);
  let receive: ((result: IteratorResult<SessionFrame>) => void) | undefined;
  const changes: AsyncIterable<SessionFrame> = {
    [Symbol.asyncIterator]: () => ({
      next: () =>
        new Promise((resolve) => {
          receive = resolve;
        }),
    }),
  };
  const session: ParakeetSession = {
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    address: "test://parakeet/settled-rendering",
    command: commandHandler(commandResult),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    watch: () =>
      Promise.resolve({
        snapshot,
        changes,
        close: () => {
          receive?.({ done: true, value: undefined });
          return Promise.resolve();
        },
      }),
  };
  const client = new QueryClient();
  clients.add(client);
  const { container, root } = mount();
  await settle(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Parakeet session={session} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await settle();
    expect(container.textContent).toContain("const settled = true;");
  });
  const liveRegion = container.querySelector('[aria-live="polite"].sr-only');
  expect(liveRegion?.getAttribute("aria-atomic")).toBe("true");
  expect(
    container.querySelector("[data-chat-scroller]")?.hasAttribute("aria-live"),
  ).toBe(false);
  expect(liveRegion?.textContent).toBe("thinking");
  highlight.mockClear();
  historyIterations.mockClear();

  let textOffset = 0;
  for (const revision of [1, 2, 3]) {
    const append =
      revision === 1
        ? "**Live revision 1**\n\n```js\nconst live = 1;"
        : `\n// Live revision ${String(revision)}\nconst live = ${String(revision)};${revision === 3 ? "\n```" : ""}`;
    await settle(() => {
      if (receive === undefined) throw new Error("Session watch is not ready");
      receive({
        done: false,
        value: sessionFrame({
          kind: "progress",
          status: "streaming",
          progress: {
            messageId: "live",
            revision,
            text: {
              offset: textOffset,
              append,
            },
            thinking: { offset: 0, append: "" },
          },
        }),
      });
    });
    textOffset += append.length;
    await vi.waitFor(async () => {
      await settle();
      expect(container.textContent).toContain(
        `Live revision ${String(revision)}`,
      );
      expect(liveRegion?.textContent).toBe("writing");
      expect(liveRegion?.textContent).not.toContain("Live revision");
    });
  }

  expect({
    settledHighlightCalls: highlight.mock.calls.filter(([code]) =>
      code.includes("const settled = true;"),
    ).length,
    historyScans: historyIterations.mock.calls.length,
  }).toEqual({ settledHighlightCalls: 0, historyScans: 0 });

  expect(
    highlight.mock.calls
      .filter(([code]) => code.includes("const live ="))
      .map(([code]) => code.trim()),
  ).toEqual([
    "const live = 1;",
    "const live = 1;\n// Live revision 2\nconst live = 2;",
    "const live = 1;\n// Live revision 2\nconst live = 2;\n// Live revision 3\nconst live = 3;",
  ]);

  await settle(() => {
    if (receive === undefined) throw new Error("Session watch is not ready");
    receive({
      done: false,
      value: sessionFrame({
        kind: "update",
        delivery: "live",
        cursor: "second-command",
        messages: [
          {
            id: "changed",
            commandId: "second-command",
            sequence: 2,
            value: {
              role: "user",
              content: "```js\nconst changed = true;\n```",
              timestamp: 2,
            },
          },
        ],
        terminals: [{ commandId: "second-command", outcome: "failed" }],
        pending: { total: 0, prompts: [], hasMore: false },
        status: "idle",
      }),
    });
  });
  await vi.waitFor(async () => {
    await settle();
    expect(container.textContent).toContain("const changed = true;");
    expect(
      container.querySelector(".parakeet-composer-row")?.textContent,
    ).toContain("failed");
  });
  expect(container.textContent).not.toContain("Live revision 3");
  expect(liveRegion?.textContent).toBe("failed");
  expect(
    highlight.mock.calls.some(([code]) =>
      code.includes("const changed = true;"),
    ),
  ).toBe(true);
});

/** Owns view-only disclosure state the way ParakeetView does. */
function DisclosureHarness({ item }: { item: ParakeetTimelineRow }) {
  const [state, setState] = useState(initialToolDisclosure);
  return (
    <TimelineItem
      item={item}
      onToggleTool={(id, defaultOpen) => {
        setState((current) => toggleDisclosure(current, id, defaultOpen));
      }}
      toolDisclosure={state}
    />
  );
}

it("shows only the latest three finished rows, followed by the group expander", () => {
  const { container, root } = mount();
  const tools = Array.from({ length: 5 }, (_, index): ToolItem => ({
    id: `call-${String(index + 1)}`,
    kind: "tool",
    name: "read",
    args: { path: `file-${String(index + 1)}.txt` },
    status: "completed",
    startedAt: index * 1000,
    result: {
      role: "toolResult",
      toolCallId: `call-${String(index + 1)}`,
      toolName: "read",
      content: [{ type: "text", text: "contents" }],
      isError: false,
      timestamp: index * 1000 + 250,
    },
  }));
  const [first, ...rest] = tools;
  if (first === undefined) throw new Error("Missing tool fixture");
  act(() => {
    root.render(<DisclosureHarness item={toolGroup([first, ...rest])} />);
  });
  expect(container.textContent).toContain("Read 5 files · 5 calls");
  expect(container.textContent).not.toContain("file-1.txt");
  expect(
    [...container.querySelectorAll("[data-parakeet-call]")].map(
      (row) => row.textContent,
    ),
  ).toEqual([
    "Read file-3.txt250ms",
    "Read file-4.txt250ms",
    "Read file-5.txt250ms",
  ]);
  const buttons = [
    ...container.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
  ];
  expect(buttons.at(-1)?.textContent).toBe("Show all 5 calls");
  expect(buttons.at(-1)?.getAttribute("aria-expanded")).toBe("false");
  expect(buttons.at(-1)?.querySelector("svg, .caps-status")).toBeNull();
  expect(buttons[0]?.textContent).toContain("Read 5 files · 5 calls4.3s");
});

it("expands the finished list and collapses it back from the trailing lead", () => {
  const { container, root } = mount();
  const tools = Array.from({ length: 5 }, (_, index): ToolItem => ({
    id: `call-${String(index + 1)}`,
    kind: "tool",
    name: "read",
    args: { path: `file-${String(index + 1)}.txt` },
    status: "completed",
    startedAt: index * 1000,
    result: {
      role: "toolResult",
      toolCallId: `call-${String(index + 1)}`,
      toolName: "read",
      content: [{ type: "text", text: "contents" }],
      isError: false,
      timestamp: index * 1000 + 250,
    },
  }));
  const [first, ...rest] = tools;
  if (first === undefined) throw new Error("Missing tool fixture");
  act(() => {
    root.render(<DisclosureHarness item={toolGroup([first, ...rest])} />);
  });
  const lead = () =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) =>
        button.textContent.includes("Show all 5 calls") ||
        button.textContent.includes("Show less"),
    );
  expect(lead()).toBeDefined();
  act(() => {
    lead()?.click();
  });
  expect(container.querySelectorAll("[data-parakeet-call]")).toHaveLength(5);
  expect(container.textContent).toContain("file-1.txt");
  expect(lead()?.textContent).toBe("Show less");
  expect(lead()?.getAttribute("aria-expanded")).toBe("true");
  expect(lead()).toBe(container.querySelectorAll("button").item(6));
  act(() => {
    lead()?.click();
  });
  expect(container.querySelectorAll("[data-parakeet-call]")).toHaveLength(3);
  expect(container.textContent).not.toContain("file-1.txt");
});

it.each([1, 2, 3])(
  "shows every row for %s finished calls without a group expander",
  (count) => {
    const { container, root } = mount();
    const tools = Array.from({ length: count }, (_, index): ToolItem => ({
      id: `call-${String(index + 1)}`,
      kind: "tool",
      name: "read",
      args: { path: `file-${String(index + 1)}.txt` },
      status: "completed",
      startedAt: index * 1000,
      result: {
        role: "toolResult",
        toolCallId: `call-${String(index + 1)}`,
        toolName: "read",
        content: [{ type: "text", text: "contents" }],
        isError: false,
        timestamp: index * 1000 + 250,
      },
    }));
    const [first, ...rest] = tools;
    if (first === undefined) throw new Error("Missing tool fixture");
    act(() => {
      root.render(<DisclosureHarness item={toolGroup([first, ...rest])} />);
    });
    expect(container.querySelectorAll("[data-parakeet-call]")).toHaveLength(
      count,
    );
    expect(container.textContent).not.toMatch(/Show all|Show less/u);
    if (count === 1) {
      expect(
        container.querySelectorAll(".caps-disclosure-trigger"),
      ).toHaveLength(1);
      expect(container.textContent).not.toContain("1 calls");
    } else {
      expect(container.textContent).toContain(`· ${String(count)} calls`);
    }
    expect(container.textContent).toContain("file-1.txt");
  },
);

it("keeps tool disclosure state interactive and renders changed tool results", () => {
  const { container, root } = mount();
  const item: ToolItem = {
    id: "tool",
    kind: "tool",
    name: "read",
    args: { path: "README.md" },
    status: "running",
  };
  act(() => {
    root.render(<DisclosureHarness item={toolGroup([item])} />);
  });
  const disclosure = container.querySelector<HTMLButtonElement>(
    "[data-parakeet-call] button[aria-expanded]",
  );
  if (disclosure === null) throw new Error("Tool disclosure is missing");
  act(() => {
    disclosure.click();
  });
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("README.md");

  act(() => {
    root.render(
      <DisclosureHarness
        item={toolGroup([
          {
            ...item,
            status: "completed",
            result: {
              role: "toolResult",
              toolCallId: "tool",
              toolName: "read",
              content: [{ type: "text", text: "New tool result" }],
              isError: false,
              timestamp: 2,
            },
          },
        ])}
      />,
    );
  });
  expect(disclosure.getAttribute("aria-expanded")).toBe("true");
  expect(
    container
      .querySelector("[data-parakeet-call]")
      ?.getAttribute("data-status"),
  ).toBe("completed");
  expect(container.textContent).toContain("New tool result");
  act(() => {
    disclosure.click();
  });
  expect(disclosure.getAttribute("aria-expanded")).toBe("false");
  expect(container.textContent).not.toContain("New tool result");
});

it("offers host tool actions only for completed successful results and preserves external links", async () => {
  const { container, root } = mount();
  const item: ToolItem = {
    id: "file",
    kind: "tool",
    name: "execute",
    args: {},
    status: "running",
    result: {
      role: "toolResult",
      toolCallId: "file",
      toolName: "execute",
      content: [{ type: "text", text: "{}" }],
      timestamp: 1,
      isError: false,
    },
  };
  const actions = vi.fn(() => <button type="button">Open file</button>);
  await settle(() => {
    root.render(
      <TimelineItem item={toolGroup([item])} renderToolActions={actions} />,
    );
  });
  expect(actions).not.toHaveBeenCalled();
  await settle(() => {
    root.render(
      <TimelineItem
        item={toolGroup([{ ...item, status: "completed" }])}
        renderToolActions={actions}
      />,
    );
  });
  expect(container.textContent).toContain("Open file");
  await settle(() => {
    root.render(
      <TimelineItem
        item={toolGroup([{ ...item, status: "error" }])}
        renderToolActions={actions}
      />,
    );
  });
  expect(container.textContent).not.toContain("Open file");
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "external",
          kind: "assistant_message",
          text: "[Documentation](https://example.com/docs)",
          pending: false,
        }}
        renderToolActions={actions}
      />,
    );
  });
  const link = container.querySelector("a");
  expect(link?.getAttribute("href")).toBe("https://example.com/docs");
  expect(link?.getAttribute("target")).toBe("_blank");
  expect(link?.getAttribute("rel")).toBe("noopener noreferrer");
});

it("hides a tool body's image parts only for results the host claims", async () => {
  const { container, root } = mount();
  const item: ToolItem = {
    id: "picture",
    kind: "tool",
    name: "execute",
    args: {},
    status: "completed",
    result: {
      role: "toolResult",
      toolCallId: "picture",
      toolName: "execute",
      content: [
        { type: "text", text: "{}" },
        { type: "image", data: "AQID", mimeType: "image/png" },
      ],
      timestamp: 1,
      isError: false,
    },
  };
  const expanded = toggleDisclosure(initialToolDisclosure, item.id, false);
  const render = (claims?: (tool: ToolItem) => boolean) =>
    settle(() => {
      root.render(
        <TimelineItem
          item={toolGroup([item])}
          toolDisclosure={expanded}
          {...(claims === undefined ? {} : { claimsToolMedia: claims })}
        />,
      );
    });
  await render();
  expect(container.querySelectorAll("img")).toHaveLength(1);
  await render(() => false);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  const claims = vi.fn(() => true);
  await render(claims);
  expect(claims).toHaveBeenCalledWith(
    expect.objectContaining({ id: "picture" }),
  );
  expect(container.querySelectorAll("img")).toHaveLength(0);
});

it("adds caller attachments only to settled successful assistant replies", async () => {
  const { container, root } = mount();
  const renderAssistantAttachment = vi.fn((text: string) => (
    <aside>Attachment for {text}</aside>
  ));
  const item = {
    id: "reply",
    kind: "assistant_message" as const,
    text: "Share: https://example.com/frog",
    pending: true,
  };
  await settle(() => {
    root.render(
      <TimelineItem
        item={item}
        renderAssistantAttachment={renderAssistantAttachment}
      />,
    );
  });
  expect(renderAssistantAttachment).not.toHaveBeenCalled();
  await settle(() => {
    root.render(
      <TimelineItem
        item={{ ...item, pending: false, isError: true }}
        renderAssistantAttachment={renderAssistantAttachment}
      />,
    );
  });
  expect(renderAssistantAttachment).not.toHaveBeenCalled();
  await settle(() => {
    root.render(
      <TimelineItem
        item={{ ...item, pending: false }}
        renderAssistantAttachment={renderAssistantAttachment}
      />,
    );
  });
  expect(container.textContent).toContain("Attachment for Share:");
});

it("keeps provider text only in existing details without markdown interpretation", async () => {
  const { container, root } = mount();
  const privateText = "provider_error: 401 Bearer sk-live-private\nretry later";
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "failed-turn",
          kind: "assistant_message",
          isError: true,
          pending: false,
          text: "This run couldn’t finish.",
          providerError: privateText,
        }}
      />,
    );
  });
  const bubble = container.querySelector('[data-provider-error="failed-turn"]');
  expect(bubble?.querySelector("p")).toBeNull();
  expect(bubble?.querySelector("details")?.open).toBe(false);
  expect(bubble?.querySelector("details pre")?.textContent).toBe(privateText);
  expect(bubble?.querySelector("a")).toBeNull();
});

it("formats only the visible assistant text and preserves the attachment input", async () => {
  const { container, root } = mount();
  const attachment = vi.fn((text: string) => <aside>{text}</aside>);
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "reply",
          kind: "assistant_message",
          text: "Made a game.\nShare: https://example.com/frog",
          pending: false,
        }}
        formatAssistantText={(text) => text.split("\n")[0] ?? ""}
        renderAssistantAttachment={attachment}
      />,
    );
  });
  expect(container.querySelector(".text-base-content")?.textContent).toBe(
    "Made a game.",
  );
  expect(attachment).toHaveBeenCalledWith(
    "Made a game.\nShare: https://example.com/frog",
  );
});

it("draws edit diffs from the headless rows, with no result envelope", () => {
  const { container, root } = mount();
  const tool: ToolItem = {
    id: "patch",
    kind: "tool",
    name: "apply_patch",
    args: {
      patch: [
        "*** Begin Patch",
        "*** Update File: src/a.ts",
        "@@ function main",
        " keep();",
        "-old();",
        "+next();",
        "*** End Patch",
      ].join("\n"),
    },
    status: "completed",
    result: {
      role: "toolResult",
      toolCallId: "patch",
      toolName: "apply_patch",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "completed",
            exitCode: 0,
            stdout: "Success.",
            stderr: "",
            truncated: false,
          }),
        },
      ],
      isError: false,
      timestamp: 2,
    },
  };
  const group = toolGroup([tool]);
  act(() => {
    root.render(<DisclosureHarness item={group} />);
  });
  const header = container.querySelector<HTMLButtonElement>(
    "[data-parakeet-call] button[aria-expanded]",
  );
  expect(header?.textContent).toContain("Updated src/a.ts");
  act(() => {
    header?.click();
  });
  const [section] = group.calls[0]?.sections ?? [];
  if (section?.kind !== "diff") throw new Error("expected a diff");
  const drawn = [...container.querySelectorAll(".caps-diff-line")].map(
    (line) => ({
      kind: line.getAttribute("data-kind"),
      text: line.textContent.replace(/^(\+|-|@@| )/u, "").replace(/\n$/u, ""),
    }),
  );
  expect(drawn).toEqual(section.lines);
  expect(container.textContent).not.toMatch(/Success|truncated|RESULT/iu);
});

it("shows the exit code of a completed call without the error tone", () => {
  const { container, root } = mount();
  const tool: ToolItem = {
    id: "grep",
    kind: "tool",
    name: "bash",
    args: { command: "grep missing notes.txt" },
    status: "completed",
    result: {
      role: "toolResult",
      toolCallId: "grep",
      toolName: "bash",
      content: [
        {
          type: "text",
          text: JSON.stringify({
            status: "completed",
            exitCode: 1,
            stdout: "",
            stderr: "",
            truncated: false,
          }),
        },
      ],
      isError: false,
      timestamp: 2,
    },
  };
  act(() => {
    root.render(<DisclosureHarness item={toolGroup([tool])} />);
  });
  const badge = [...container.querySelectorAll(".badge")].find(
    (element) => element.textContent === "exit 1",
  );
  expect(badge).toBeDefined();
  expect(badge?.classList.contains("badge-error")).toBe(false);
});

it("keeps admission diagnostics out of the chat and preserves dismissal", async () => {
  const { container, root } = mount();
  const dismiss = vi.fn();
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "failed-prompt",
          kind: "user_message",
          text: "Try this",
          status: "failed",
          requestId: "request-1",
          error: "admission diagnostic fixture",
        }}
        onDismissFailed={dismiss}
      />,
    );
  });
  expect(container.textContent).toContain(
    "Your prompt didn’t make it through.",
  );
  expect(container.textContent).not.toContain("admission diagnostic fixture");
  await settle(() =>
    container.querySelector<HTMLButtonElement>("button")?.click(),
  );
  expect(dismiss).toHaveBeenCalledWith("request-1");
});

it("words a failed Agent message for an Agent, not as the human's prompt", async () => {
  const { container, root } = mount();
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "failed-agent-message",
          kind: "user_message",
          text: "From the other Agent",
          status: "failed",
          requestId: "request-2",
          author: { id: "agent_a", name: "Research agent", kind: "agent" },
        }}
        onDismissFailed={vi.fn()}
      />,
    );
  });
  expect(container.textContent).toContain(
    "That Agent message didn’t make it through.",
  );
  expect(container.textContent).not.toContain("Your prompt");
});

it("updates settled host output when renderer dependencies change", () => {
  const { container, root } = mount();
  const item: ParakeetTimelineRow = {
    id: "host-rendering",
    kind: "assistant_message",
    text: "Reply",
    pending: false,
  };
  const render = (prefix: string) => {
    act(() => {
      root.render(
        <TimelineItem
          item={item}
          formatAssistantText={(text) => `${prefix}: ${text}`}
          renderAssistantAttachment={(text) => (
            <aside>
              {prefix} attachment: {text}
            </aside>
          )}
        />,
      );
    });
  };
  render("First");
  expect(container.textContent).toContain("First: Reply");
  render("Second");
  expect(container.textContent).toContain("Second: Reply");
  expect(container.querySelector("aside")?.textContent).toBe(
    "Second attachment: Reply",
  );
  expect(container.textContent).not.toContain("First");
});

it("shows the admitted key name on the simple user rail without an avatar", async () => {
  const { container, root } = mount();
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "key-command",
          kind: "user_message",
          status: "confirmed",
          text: "Inspect the project",
          author: { id: "team-key:key-a", name: "Zed local project" },
        }}
      />,
    );
  });
  expect(
    container.querySelector('[data-author="team-key:key-a"]')?.textContent,
  ).toBe("Zed local project");
  expect(container.textContent).toContain("Inspect the project");
  expect(container.querySelector("img")).toBeNull();
});

const agentReply: ParakeetTimelineRow = {
  id: "agent-reply",
  kind: "user_message",
  status: "confirmed",
  text: "Findings: three kilns ready",
  author: { id: "agent_research", name: "Research agent", kind: "agent" },
};

it("starts another Agent's message collapsed as one line: sigil, name, preview (Levi: should start collapsed)", () => {
  const { container, root } = mount();
  act(() => {
    root.render(<DisclosureHarness item={agentReply} />);
  });
  const block = container.querySelector("[data-agent-message]");
  const toggle = block?.querySelector("button");
  expect(toggle?.getAttribute("aria-expanded")).toBe("false");
  expect(toggle?.querySelector('[data-sigil="agent"]')).not.toBeNull();
  expect(toggle?.textContent).toBe(
    "Research agent· Findings: three kilns ready",
  );
  expect(block?.children).toHaveLength(1);
  expect(container.textContent).not.toContain("↳");
  expect(container.querySelector('[data-speaker="user"]')).toBeNull();
  expect(container.querySelector("img")).toBeNull();
});

it("expands another Agent's message to the full block and collapses it back (Levi: and be expandable)", () => {
  const { container, root } = mount();
  act(() => {
    root.render(<DisclosureHarness item={agentReply} />);
  });
  const toggle = () =>
    container.querySelector<HTMLButtonElement>("[data-agent-message] button");
  act(() => {
    toggle()?.click();
  });
  const block = container.querySelector("[data-agent-message]");
  expect(toggle()?.getAttribute("aria-expanded")).toBe("true");
  expect(toggle()?.textContent).toBe("Research agent");
  expect(block?.children[1]?.textContent).toBe("Findings: three kilns ready");
  expect(container.textContent).not.toContain("↳");
  act(() => {
    toggle()?.click();
  });
  expect(toggle()?.getAttribute("aria-expanded")).toBe("false");
  expect(
    container.querySelector("[data-agent-message]")?.children,
  ).toHaveLength(1);
});

it("keeps a human-authored line as the user bubble (human lines unchanged)", async () => {
  const { container, root } = mount();
  await settle(() => {
    root.render(
      <TimelineItem
        item={{
          id: "human-line",
          kind: "user_message",
          status: "confirmed",
          text: "↳ Research agent replied: done",
          author: { id: "visitor_ada", name: "Ada" },
        }}
      />,
    );
  });
  expect(container.querySelector('[data-speaker="user"]')).not.toBeNull();
  expect(container.querySelector("[data-agent-message]")).toBeNull();
});

it("shows a single tool call once and expands that call directly", () => {
  const { container, root } = mount();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.add(client);
  const tool: ToolItem = {
    id: "single-read",
    kind: "tool",
    name: "read",
    args: { path: "check.txt" },
    status: "completed",
    startedAt: 0,
    result: {
      role: "toolResult",
      toolCallId: "single-read",
      toolName: "read",
      content: [{ type: "text", text: "Passed" }],
      isError: false,
      timestamp: 250,
    },
  };
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <DisclosureHarness item={toolGroup([tool])} />
      </QueryClientProvider>,
    );
  });
  expect(container.querySelectorAll(".caps-disclosure-trigger")).toHaveLength(
    1,
  );
  expect(container.textContent.match(/Read check\.txt/gu)).toHaveLength(1);
  expect(container.textContent).not.toContain("1 calls");
  expect(container.textContent).not.toContain("Show all");
  const lead = container.querySelector<HTMLButtonElement>(
    "button[aria-expanded]",
  );
  expect(lead?.getAttribute("aria-expanded")).toBe("false");
  act(() => lead?.click());
  expect(lead?.getAttribute("aria-expanded")).toBe("true");
  expect(container.textContent).toContain("Passed");
  expect(container.querySelectorAll(".caps-disclosure-trigger")).toHaveLength(
    1,
  );
  const second: ToolItem = {
    ...tool,
    id: "second-read",
    args: { path: "other.txt" },
    result: {
      role: "toolResult",
      toolCallId: "second-read",
      toolName: "read",
      content: [{ type: "text", text: "Other contents" }],
      isError: false,
      timestamp: 300,
    },
  };
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <DisclosureHarness item={toolGroup([tool, second])} />
      </QueryClientProvider>,
    );
  });
  expect(container.textContent).toContain("Read 2 files · 2 calls");
  expect(
    container
      .querySelector("[data-parakeet-call] button[aria-expanded]")
      ?.getAttribute("aria-expanded"),
  ).toBe("true");
  expect(container.textContent).toContain("Passed");
});

it("labels each compaction notice result, stale and insufficient as skipped", () => {
  const { container, root } = mount();
  const labels = (
    ["nothing_to_compact", "failed", "stale", "insufficient"] as const
  ).map((result) => {
    act(() => {
      root.render(
        <TimelineItem
          item={{
            id: `notice-${result}`,
            kind: "compaction_notice",
            at: 1,
            trigger: "threshold",
            result,
            diagnostic: null,
          }}
        />,
      );
    });
    return container.textContent;
  });
  expect(labels).toEqual([
    "· nothing to compact",
    "· compaction failed",
    "· compaction skipped: the context moved on",
    "· compaction skipped: the summary would not fit",
  ]);
});

/**
 * A scroller with real clamping: scrollTop can never pass the sizer the
 * component has rendered so far, as in a browser. Rows are 100px tall unless
 * `heights` overrides their id.
 */
function mockScrollGeometry(heights: Map<string, number>) {
  let viewportHeight = 400;
  const offsets = new WeakMap<Element, number>();
  const isScroller = (element: Element) =>
    element.hasAttribute("data-chat-scroller");
  const sizerHeight = (element: Element) => {
    const sizer = element.firstElementChild;
    return sizer instanceof HTMLElement
      ? Number.parseFloat(sizer.style.height) || 0
      : 0;
  };
  const maxTop = (element: Element) =>
    Math.max(0, sizerHeight(element) - viewportHeight);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return isScroller(this)
        ? viewportHeight
        : (heights.get(this.dataset.parakeetId ?? "") ?? 100);
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const height = isScroller(this) ? viewportHeight : 100;
      return new DOMRect(0, 0, 800, height);
    },
  );
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isScroller(this) ? viewportHeight : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return isScroller(this) ? sizerHeight(this) : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: HTMLElement) {
      return offsets.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      offsets.set(this, Math.min(Math.max(0, value), maxTop(this)));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value(this: HTMLElement, options: ScrollToOptions) {
      const before = this.scrollTop;
      this.scrollTop = options.top ?? 0;
      // A browser reports a scroll after the script that caused it, and only
      // when the position changed.
      if (this.scrollTop !== before)
        queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
    },
  });
  return {
    setViewportHeight: (height: number) => {
      viewportHeight = height;
    },
    distanceFromEnd: (scroller: HTMLElement) =>
      sizerHeight(scroller) - viewportHeight - scroller.scrollTop,
    scrollerTo: (scroller: HTMLElement, top: number) => {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
    },
  };
}

function userRow(index: number) {
  return {
    id: `row-${String(index)}`,
    sequence: index + 1,
    commandId: null,
    value: {
      role: "user" as const,
      content: `Row ${String(index)}`,
      timestamp: index + 1,
    },
  };
}

async function mountTimeline(initialRows: number) {
  const snapshot = sessionSnapshot({
    messages: Array.from({ length: initialRows }, (_, index) => userRow(index)),
    status: "idle",
  });
  let receive: ((result: IteratorResult<SessionFrame>) => void) | undefined;
  const session: ParakeetSession = {
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    address: "test://parakeet/timeline-follow",
    command: commandHandler(commandResult),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    watch: () =>
      Promise.resolve({
        snapshot,
        changes: {
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise((resolve) => {
                receive = resolve;
              }),
          }),
        },
        close: () => {
          receive?.({ done: true, value: undefined });
          return Promise.resolve();
        },
      }),
  };
  const client = new QueryClient();
  clients.add(client);
  const { container, root } = mount();
  await settle(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Parakeet session={session} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(async () => {
    await settle();
    expect(receive).toBeDefined();
    expect(container.textContent).toContain(`Row ${String(initialRows - 1)}`);
  });
  const append = async (from: number, to: number) => {
    await settle(() =>
      receive?.({
        done: false,
        value: sessionFrame({
          kind: "update",
          delivery: "live",
          cursor: `cursor-${String(to)}`,
          messages: Array.from({ length: to - from }, (_, index) =>
            userRow(from + index),
          ),
          terminals: [],
          pending: { total: 0, prompts: [], hasMore: false },
          status: "idle",
        }),
      }),
    );
    await settle();
  };
  const scroller = container.querySelector<HTMLElement>("[data-chat-scroller]");
  if (scroller === null) throw new Error("No chat scroller");
  return { append, container, root, scroller };
}

const renderedIds = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-parakeet-id]")].map((element) =>
    element.getAttribute("data-parakeet-id"),
  );

it("keeps following the latest output after the last row grows", async () => {
  const heights = new Map<string, number>();
  const geometry = mockScrollGeometry(heights);
  const { append, container, scroller } = await mountTimeline(8);
  await settle();
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);

  // The last row grows by 2px and the scroller is left 2px from the end, as a
  // clamped scroll correction leaves it before the sizer has grown.
  heights.set("row-7", 102);
  await append(8, 9);
  geometry.scrollerTo(scroller, scroller.scrollTop - 2);
  await settle();
  expect(geometry.distanceFromEnd(scroller)).toBeGreaterThan(1);

  await append(9, 19);
  await vi.waitFor(async () => {
    await settle();
    expect(renderedIds(container)).toContain("row-18");
  });
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
});

it("leaves a reader who scrolled up where they are when output arrives", async () => {
  const geometry = mockScrollGeometry(new Map());
  const { append, container, scroller } = await mountTimeline(20);
  await vi.waitFor(async () => {
    await settle();
    expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  });
  // The virtualizer confirms its pin to the end on the next animation frame
  // and, until it has, re-pins when rows are appended. Reaching the end is not
  // that confirmation, so let the frame run before the reader scrolls away;
  // otherwise whether the frame lands before or after the scroll depends on
  // machine load.
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => {
        resolve();
      });
    });
  });
  await settle(() => {
    scroller.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, deltaY: -120 }),
    );
    geometry.scrollerTo(scroller, 300);
  });
  await settle();

  await append(20, 30);
  await settle();
  expect(scroller.scrollTop).toBe(300);
  expect(renderedIds(container)).not.toContain("row-29");
});

it("keeps a reader away when output arrives before the initial end scroll settles", async () => {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  const frame = async () => {
    const callbacks = [...frames.values()];
    frames.clear();
    await settle(() => {
      for (const callback of callbacks) callback(performance.now());
    });
  };
  const heights = new Map(
    Array.from({ length: 21 }, (_, index) => [`row-${String(index)}`, 72]),
  );
  const geometry = mockScrollGeometry(heights);
  const { append, scroller } = await mountTimeline(20);
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  const scrollTo = vi.spyOn(HTMLElement.prototype, "scrollTo");

  // Leave before the virtualizer confirms its initial indexed end target.
  // Native scroll events also cover scrollbar and programmatic scrolling.
  await settle(() => {
    geometry.scrollerTo(scroller, 0);
  });
  await frame();
  await frame();
  expect(scroller.scrollTop).toBe(0);
  expect(scrollTo).not.toHaveBeenCalled();

  await append(20, 21);
  await frame();
  await frame();
  expect(scroller.scrollTop).toBe(0);
});

/** A settled timeline at its end, whose rows and viewport can change size. */
async function resizableTimeline() {
  const observers = new Set<Observer>();
  class Observer implements ResizeObserver {
    readonly elements = new Set<Element>();
    constructor(readonly callback: ResizeObserverCallback) {
      observers.add(this);
    }
    observe(element: Element) {
      this.elements.add(element);
    }
    unobserve(element: Element) {
      this.elements.delete(element);
    }
    disconnect() {
      this.elements.clear();
    }
  }
  vi.stubGlobal("ResizeObserver", Observer);
  const heights = new Map<string, number>();
  const geometry = mockScrollGeometry(heights);
  const timeline = await mountTimeline(20);
  const { container, scroller } = timeline;
  const nextFrame = () =>
    act(async () => {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          resolve();
        });
      });
    });
  const report = (element: Element, height: number) => {
    const size = { blockSize: height, inlineSize: 800 };
    const entry = {
      borderBoxSize: [size],
      contentBoxSize: [size],
      contentRect: new DOMRect(0, 0, 800, height),
      devicePixelContentBoxSize: [size],
      target: element,
    };
    for (const observer of observers)
      if (observer.elements.has(element)) observer.callback([entry], observer);
  };
  const resizeRows = (height: number, ids?: readonly string[]) => {
    for (const element of container.querySelectorAll("[data-parakeet-id]")) {
      if (!(element instanceof HTMLElement)) continue;
      const id = element.dataset.parakeetId;
      if (id === undefined || ids?.includes(id) === false) continue;
      heights.set(id, height);
      report(element, height);
    }
  };

  await act(async () => {
    report(scroller, 400);
    resizeRows(100);
    await Promise.resolve();
  });
  await nextFrame();
  await nextFrame();
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  return { ...timeline, geometry, nextFrame, report, resizeRows };
}

it("keeps following when the list corrects its own position, and when the window then narrows", async () => {
  const { container, geometry, nextFrame, report, resizeRows, scroller } =
    await resizableTimeline();

  // Two rows turn out shorter than estimated, so the list moves itself up,
  // and the composer takes a line from it. Nobody scrolled.
  await act(async () => {
    resizeRows(73, ["row-17", "row-18"]);
    await Promise.resolve();
    geometry.setViewportHeight(350);
    report(scroller, 350);
    await Promise.resolve();
  });
  await settle();
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  // Then a narrower window wraps every row.
  await act(async () => {
    resizeRows(160);
    await Promise.resolve();
  });
  await nextFrame();
  await nextFrame();
  await settle();
  expect(renderedIds(container)).toContain("row-19");
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
});

it("leaves the list with a reader whose wheel lands on the list's own correction", async () => {
  const { append, container, geometry, nextFrame, resizeRows, scroller } =
    await resizableTimeline();
  await act(async () => {
    scroller.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, deltaY: -120 }),
    );
    resizeRows(73, ["row-17", "row-18"]);
    scroller.scrollTop -= 100;
    await Promise.resolve();
  });
  await nextFrame();
  await append(20, 30);
  await nextFrame();
  expect(geometry.distanceFromEnd(scroller)).toBeGreaterThan(32);
  expect(renderedIds(container)).not.toContain("row-29");
});

it("counts a position the list wrote once, so a reader can go there", async () => {
  const { append, container, geometry, nextFrame, resizeRows, scroller } =
    await resizableTimeline();
  await act(async () => {
    resizeRows(73, ["row-17", "row-18"]);
    await Promise.resolve();
  });
  const written = scroller.scrollTop;
  await append(20, 25);
  await nextFrame();
  await nextFrame();
  expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  expect(scroller.scrollTop).toBeGreaterThan(written);

  await settle(() => {
    geometry.scrollerTo(scroller, written);
  });
  await nextFrame();
  await append(25, 35);
  await nextFrame();
  expect(scroller.scrollTop).toBe(written);
  expect(renderedIds(container)).not.toContain("row-34");
});

it("keeps following after an upward key that moved nothing", async () => {
  const { append, geometry, nextFrame, scroller } = await resizableTimeline();
  await settle(() => {
    scroller.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: "ArrowUp" }),
    );
  });
  await append(20, 30);
  await vi.waitFor(async () => {
    await nextFrame();
    expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  });
});

it("keeps following when a rotated window makes the browser move the scroller", async () => {
  const { append, container, geometry, nextFrame, report, scroller } =
    await resizableTimeline();
  await act(async () => {
    // The browser moves first and reports it with the new height.
    geometry.setViewportHeight(200);
    geometry.scrollerTo(scroller, scroller.scrollTop - 40);
    report(scroller, 200);
    await Promise.resolve();
  });
  await append(20, 30);
  await vi.waitFor(async () => {
    await nextFrame();
    expect(geometry.distanceFromEnd(scroller)).toBeLessThanOrEqual(1);
  });
  expect(renderedIds(container)).toContain("row-29");
});

it("leaves the list with a reader whose browser scrolled before it reported the wheel", async () => {
  const { append, container, geometry, nextFrame, scroller } =
    await resizableTimeline();
  await settle(() => {
    scroller.scrollTop -= 100;
    scroller.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, deltaY: -100 }),
    );
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  // Longer than an upward input is waited for.
  await new Promise((resolve) => setTimeout(resolve, 400));
  await append(20, 30);
  await nextFrame();
  expect(geometry.distanceFromEnd(scroller)).toBeGreaterThan(32);
  expect(renderedIds(container)).not.toContain("row-29");
});
