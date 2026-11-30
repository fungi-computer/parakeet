// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { RetriedCallsContext, ToolGroup } from "../src/components/ToolGroup.js";
import {
  initialToolDisclosure,
  retriedCallsFor,
  retriedToolCalls,
  toolGroup,
} from "../src/core/tool-groups.js";
import type {
  AssistantMessageItem,
  ToolItem,
  UserMessageItem,
} from "../src/store/types.js";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const reason = "Patch hunk does not match AGENTS.md.";

function tool(
  id: string,
  name: string,
  failed: boolean,
  at: number,
  commandId?: string,
): ToolItem {
  const item: ToolItem = {
    args:
      name === "apply_patch"
        ? {
            patch: "*** Begin Patch\n*** Update File: AGENTS.md\n*** End Patch",
          }
        : { code: "return await env.files.list({path: '.'});" },
    id,
    kind: "tool",
    name,
    startedAt: at,
    status: failed ? "error" : "completed",
    result: {
      role: "toolResult",
      toolCallId: id,
      toolName: name,
      isError: failed,
      timestamp: at + 100,
      content: [{ type: "text", text: failed ? reason : "[]" }],
    },
  };
  return commandId === undefined ? item : { ...item, commandId };
}

function render(
  tools: readonly [ToolItem, ...ToolItem[]],
  turnRunning = false,
) {
  const group = toolGroup(tools);
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => {
    root.render(
      <RetriedCallsContext.Provider
        value={retriedToolCalls([group], {
          running: turnRunning,
          windowCut: false,
        })}
      >
        <ToolGroup
          group={group}
          disclosure={initialToolDisclosure}
          onToggle={() => undefined}
        />
      </RetriedCallsContext.Provider>,
    );
  });
  return container;
}

const retrying = (id: string, at: number): ToolItem => ({
  ...tool(id, "execute", false, at),
  status: "running",
});

it("folds a failed call the run went past into a compact row with its status dot", () => {
  const container = render([
    tool("p1", "apply_patch", true, 1),
    tool("s1", "execute", false, 500),
  ]);
  // The failure is a row, not a red block: its reason stays folded away.
  expect(container.textContent).not.toContain(reason);
  expect(container.textContent).toContain("Retried");
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("still opens a failure that nothing went past", () => {
  const container = render([
    tool("s1", "execute", false, 1),
    tool("p1", "apply_patch", true, 500),
  ]);
  expect(container.textContent).toContain(reason);
});

it("never claims success for a failed call, in its row or in the summary", () => {
  const group = toolGroup([
    tool("p1", "apply_patch", true, 1),
    tool("s1", "execute", false, 500),
  ]);
  const [failed, done] = group.calls;
  expect(failed?.verb).toBe("Couldn't update");
  expect(done?.verb).not.toMatch(/Couldn't/u);
  // The summary names the failure instead of counting an edit as done.
  expect(group.summary).toBe("Ran 1 script, 1 edit failed");
  expect(group.summary).not.toMatch(/edited/iu);
  const container = render([
    tool("p1", "apply_patch", true, 1),
    tool("s1", "execute", false, 500),
  ]);
  expect(container.textContent).toContain("Couldn't update");
  expect(container.textContent).not.toContain("Updated");
  expect(container.textContent).not.toContain("Edited");
  // A lone failed call reads as a failure too.
  expect(toolGroup([tool("p2", "apply_patch", true, 1)]).summary).toMatch(
    /^Couldn't update/u,
  );
});

it("shows a failure as Retried, folded and with no alarm, while a later call is still running", () => {
  const container = render([
    tool("p1", "apply_patch", true, 1),
    retrying("s2", 500),
  ]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("Retried");
  expect(container.textContent).not.toContain(reason);
});

it("shows the last failure as Retried while the turn is still running, and as the alarm once the turn ended on it", () => {
  const failure = [
    tool("s1", "execute", false, 1),
    tool("p1", "apply_patch", true, 500),
  ] as const;
  const running = render([...failure], true);
  expect(running.querySelector('[role="alert"]')).toBeNull();
  expect(running.textContent).toContain("Retried");
  expect(running.textContent).not.toContain(reason);
  const ended = render([...failure], false);
  expect(ended.textContent).toContain(reason);
  expect(ended.textContent).not.toContain("Retried");
  expect(ended.querySelector('[role="alert"]')).not.toBeNull();
});

it("keeps the real error text on a retried call, one click away", () => {
  const group = toolGroup([
    tool("p1", "apply_patch", true, 1),
    tool("s1", "execute", false, 500),
  ]);
  const failed = group.calls[0];
  expect(failed?.superseded).toBe(true);
  expect(failed?.error).toContain(reason);
});

it("counts a failure the Agent retried as retried in the group summary, never as failed", () => {
  const pair = [
    tool("p1", "apply_patch", true, 1),
    tool("s1", "execute", false, 500),
  ] as const;
  for (const turnRunning of [false, true]) {
    const text = render([...pair], turnRunning).textContent;
    expect(text).toContain("1 retried");
    expect(text).not.toMatch(/\b1 edit failed\b/u);
  }
  // Ended on the failure: it is a failure, and the summary says so.
  const ended = render(
    [tool("s1", "execute", false, 1), tool("p1", "apply_patch", true, 500)],
    false,
  ).textContent;
  expect(ended).toMatch(/failed/u);
  expect(ended).not.toContain("retried");
});

const user = (id: string): UserMessageItem => ({
  id,
  kind: "user_message",
  status: "confirmed",
  text: id,
});
const text = (id: string): AssistantMessageItem => ({
  id,
  kind: "assistant_message",
  pending: false,
  text: "Let me try another way.",
});

describe("retriedToolCalls", () => {
  const failed = () => toolGroup([tool("f1", "apply_patch", true, 1)]);
  const done = () => toolGroup([tool("s1", "execute", false, 500)]);

  it("treats a later call in a later group, after assistant text, as going past the failure", () => {
    expect([
      ...retriedToolCalls([user("u1"), failed(), text("a"), done()], {
        running: false,
        windowCut: false,
      }),
    ]).toEqual(["f1"]);
  });

  it("keeps the last call of the live turn quiet only while that turn runs", () => {
    const items = [user("u1"), failed()];
    expect([
      ...retriedToolCalls(items, { running: true, windowCut: false }),
    ]).toEqual(["f1"]);
    expect([
      ...retriedToolCalls(items, { running: false, windowCut: false }),
    ]).toEqual([]);
  });

  it("never reads a failure an earlier turn ended on as retried because a new turn runs", () => {
    const items = [user("u1"), failed(), user("u2"), done()];
    expect([
      ...retriedToolCalls(items, { running: true, windowCut: false }),
    ]).toEqual([]);
  });

  it("does not end the running turn at a queued, pending, accepted or failed send", () => {
    for (const status of ["queued", "pending", "accepted", "failed"] as const) {
      const send: UserMessageItem = { ...user("u2"), status };
      expect([
        ...retriedToolCalls([user("u1"), failed(), send], {
          running: true,
          windowCut: false,
        }),
      ]).toEqual(["f1"]);
    }
  });

  it("makes no alarm of a last failure when newer history is not loaded", () => {
    const items = [user("u1"), failed()];
    expect([
      ...retriedToolCalls(items, { running: false, windowCut: true }),
    ]).toEqual(["f1"]);
  });

  describe("a delivered message follows the Agent's run", () => {
    const sent = (id: string, commandId: string): UserMessageItem => ({
      ...user(id),
      commandId,
    });
    const failedIn = (commandId: string) =>
      toolGroup([tool("f1", "apply_patch", true, 1, commandId)]);
    const doneIn = (commandId: string) =>
      toolGroup([tool("s1", "execute", false, 500, commandId)]);
    const none = { running: false, windowCut: false };

    it("does not end the turn at a steer delivered mid-run: the Agent goes on in the same run", () => {
      const items = [
        sent("u1", "c1"),
        failedIn("c1"),
        sent("u2", "c2"),
        doneIn("c1"),
      ];
      expect([...retriedToolCalls(items, none)]).toEqual(["f1"]);
    });

    it("starts a new turn at a message the Agent answers as its own run", () => {
      const items = [
        sent("u1", "c1"),
        failedIn("c1"),
        sent("u2", "c2"),
        doneIn("c2"),
      ];
      expect([...retriedToolCalls(items, none)]).toEqual([]);
    });

    it("does not end the turn while the reply to a steer is still streaming, named or not", () => {
      const streaming = (commandId?: string): AssistantMessageItem => {
        const row: AssistantMessageItem = {
          id: "streaming",
          kind: "assistant_message",
          pending: true,
          text: "On it",
        };
        return commandId === undefined ? row : { ...row, commandId };
      };
      const running = { running: true, windowCut: false };
      // Progress stamped with the run it belongs to: the steer's reply is run c1.
      expect([
        ...retriedToolCalls(
          [sent("u1", "c1"), failedIn("c1"), sent("u2", "c2"), streaming("c1")],
          running,
        ),
      ]).toEqual(["f1"]);
      // Progress with no run named is skipped, so the steer has no output yet.
      expect([
        ...retriedToolCalls(
          [sent("u1", "c1"), failedIn("c1"), sent("u2", "c2"), streaming()],
          running,
        ),
      ]).toEqual(["f1"]);
    });

    it("keeps a delivered message with no output yet from ending a run that is still working", () => {
      const items = [sent("u1", "c1"), failedIn("c1"), sent("u2", "c2")];
      expect([
        ...retriedToolCalls(items, { running: true, windowCut: false }),
      ]).toEqual(["f1"]);
      expect([...retriedToolCalls(items, none)]).toEqual([]);
    });
  });

  it("makes no alarm of a last failure while newer history is unloaded, through the timeline's own wiring", () => {
    const timeline = (hasNewerHistory: boolean) => ({
      settled: [user("u1"), failed()],
      tail: [],
      hasNewerHistory,
    });
    expect([...retriedCallsFor(timeline(true), false)]).toEqual(["f1"]);
    expect([...retriedCallsFor(timeline(false), false)]).toEqual([]);
  });

  it("does not end a turn at an extension's answer line", () => {
    const answer: UserMessageItem = { ...user("answer"), outcome: "own" };
    expect([
      ...retriedToolCalls([user("u1"), failed(), answer, done()], {
        running: false,
        windowCut: false,
      }),
    ]).toEqual(["f1"]);
  });
});

it("remounts the error text when a failure becomes the alarm, so it is announced once", () => {
  const failure = tool("p1", "apply_patch", true, 1);
  const group = toolGroup([failure]);
  const container = document.createElement("div");
  const root = createRoot(container);
  const draw = (retriedIds: ReadonlySet<string>) => {
    act(() => {
      root.render(
        <RetriedCallsContext.Provider value={retriedIds}>
          <ToolGroup
            group={group}
            disclosure={{
              ...initialToolDisclosure,
              overrides: new Map([[failure.id, true]]),
            }}
            onToggle={() => undefined}
          />
        </RetriedCallsContext.Provider>,
      );
    });
  };
  // Opened by the person while it was quiet: the text is there, with no role.
  draw(new Set([failure.id]));
  const quiet = container.querySelector("[data-parakeet-call-body] p");
  expect(quiet?.textContent).toContain(reason);
  expect(quiet?.getAttribute("role")).toBeNull();
  // The turn ends on it: a new node carries the alert, not the old one with a role added.
  draw(new Set());
  const alarm = container.querySelector("[data-parakeet-call-body] p");
  expect(alarm?.getAttribute("role")).toBe("alert");
  expect(alarm).not.toBe(quiet);
});
