// @vitest-environment jsdom
import { act, useMemo, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { ApprovalCard } from "../src/components/ApprovalCard.js";
import { createParakeetInteractions } from "../src/commands/interactions.js";
import { useApprovalAwaiting } from "../src/use-approval-awaiting.js";
import { approvalSource, request, review } from "./approval-card.fixture.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

type Key = readonly [string, KeyboardEventInit?];

async function mount(options: Parameters<typeof approvalSource>[1] = {}) {
  vi.useFakeTimers();
  const owner = approvalSource(request(), options);
  function Host() {
    const store = useMemo(createParakeetInteractions, []);
    const [draft, setDraft] = useState("");
    useApprovalAwaiting({
      source: owner.source,
      store,
      home: "",
      width: 72,
      noteLimit: 100,
      onFailure: () => undefined,
    });
    const { approvals } = useSyncExternalStore(store.subscribe, store.snapshot);
    return (
      <>
        {approvals.current === undefined ? null : (
          <ApprovalCard
            key={approvals.current.key}
            card={approvals.current}
            onLeave={() => {
              document.querySelector("textarea")?.focus();
            }}
          />
        )}
        <textarea
          autoFocus
          value={draft}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
          }}
        />
      </>
    );
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Host />);
    await Promise.resolve();
  });
  onTestFinished(async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    container.remove();
    vi.useRealTimers();
  });
  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
  const button = (label: string) => {
    const found = Array.from(container.querySelectorAll("button")).find(
      (entry) => entry.textContent.replace(/^\d|\d$/u, "").trim() === label,
    );
    if (found === undefined) throw new Error(`No ${label} button`);
    return found;
  };
  const click = (label: string) =>
    act(async () => {
      button(label).click();
      await Promise.resolve();
    });
  /** What a browser does with a key: the event, then its press of a button. */
  const press = async (...keys: readonly Key[]) => {
    for (const [key, init] of keys)
      await act(async () => {
        const target = document.activeElement ?? document.body;
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...init,
        });
        const native = target.dispatchEvent(event);
        if (native && target instanceof HTMLButtonElement)
          if (key === "Enter" || key === " ") target.click();
        await Promise.resolve();
      });
  };
  return { ...owner, container, settle, button, click, press };
}

const orders: readonly (readonly [string, readonly Key[]])[] = [
  ["Cmd+Enter", [["Enter", { metaKey: true }]]],
  ["Ctrl+Enter", [["Enter", { ctrlKey: true }]]],
  ["Alt+Space", [[" ", { altKey: true }]]],
  ["Cmd+Enter then Enter", [["Enter", { metaKey: true }], ["Enter"]]],
  ["a held 1", [["1", { repeat: true }]]],
  ["Cmd+1", [["1", { metaKey: true }]]],
  ["2, then a reason with a 1", [["2"], ["1"], ["j"], ["k"]]],
];
for (const [name, options] of [
  ["a command", { review }],
  ["an App change", {}],
] as const)
  for (const [order, keys] of orders)
    for (const start of ["Deny", "Details"])
      it(`${order} on ${name}, from ${start}, never approves`, async () => {
        const { sent, button, press, settle } = await mount(options);
        await settle();
        act(() => {
          button(start).focus();
        });
        await press(...keys);
        await settle();
        expect(sent.map(({ decision }) => decision)).not.toContain("approve");
      });

it("a modifier never approves, even on Approve once", async () => {
  const { sent, button, press, settle } = await mount();
  await settle();
  act(() => {
    button("Approve once").focus();
  });
  await press(
    ["Enter", { metaKey: true }],
    ["Enter", { ctrlKey: true }],
    [" ", { altKey: true }],
    ["1", { altKey: true }],
    ["y"],
    ["Enter", { repeat: true }],
  );
  expect(sent).toEqual([]);
});

it("an arriving card leaves the keyboard in the message", async () => {
  const { container } = await mount();
  expect(document.activeElement).toBe(container.querySelector("textarea"));
});

it("Deny, ←, Enter approves; Tab and Escape go back to the message and nothing is sent", async () => {
  const { container, sent, button, press, settle } = await mount();
  await settle();
  for (const key of ["Tab", "Escape"]) {
    act(() => {
      button("Deny").focus();
    });
    await press([key]);
    expect(document.activeElement).toBe(container.querySelector("textarea"));
  }
  expect(sent).toEqual([]);
  act(() => {
    button("Deny").focus();
  });
  await press(["ArrowLeft"], ["Enter"]);
  expect(sent.map(({ decision }) => decision)).toEqual(["approve"]);
  // The card is gone and the keyboard is back in the message.
  expect(document.activeElement).toBe(container.querySelector("textarea"));
});

it("on the card, 1 approves, 2 asks why not, 3 opens the details, j and k move", async () => {
  const { container, sent, button, press, settle } = await mount({ review });
  // In the message, numbers and letters are only text.
  await press(["1"], ["2"], ["j"]);
  expect(container.textContent).toContain("Approve once");
  await settle();
  act(() => {
    button("Deny").focus();
  });
  await press(["k"]);
  expect(document.activeElement).toBe(button("Approve once"));
  await press(["j"], ["ArrowDown"]);
  expect(document.activeElement).toBe(button("Always allow…"));
  await press(["ArrowDown"]);
  expect(document.activeElement).toBe(button("Details"));
  await press(["3"]);
  expect(container.textContent).toContain("Hide details");
  await press(["2"]);
  expect(document.activeElement?.tagName).toBe("INPUT");
  const reason = container.querySelector("input");
  expect(reason?.placeholder).toContain("Enter sends it");
  // Holding the 2 that opened the step writes nothing.
  const held = new KeyboardEvent("keydown", {
    key: "2",
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  expect(reason?.dispatchEvent(held)).toBe(false);
  await press(["1"], ["2"], ["j"], ["Escape"]);
  expect(sent).toEqual([]);
  await press(["1"]);
  // The half second after a step protects it like a click.
  expect(sent).toEqual([]);
  await settle();
  await press(["1"], ["1"]);
  expect(sent.map(({ decision }) => decision)).toEqual(["approve"]);
});

it("two fast clicks approve one request, and none in the first half second", async () => {
  const { sent, click, settle, container, publish } = await mount();
  await click("Approve once");
  expect(sent).toEqual([]);
  await settle();
  // The request changes under the pointer.
  await act(async () => {
    publish(request({ revision: 8, fingerprint: "0".repeat(64) }));
    await Promise.resolve();
  });
  await click("Approve once");
  expect(sent).toEqual([]);
  await settle();
  await act(async () => {
    const approve = container.querySelector<HTMLButtonElement>("[data-main]");
    approve?.click();
    approve?.click();
    await Promise.resolve();
  });
  expect(sent).toMatchObject([{ decision: "approve", expectedRevision: 8 }]);
});

it("Approve stays on a card with hidden lines, and leaves while the reason is open", async () => {
  const long = await mount({
    review: { ...review, command: "echo\n".repeat(12) },
  });
  expect(long.container.textContent).toContain("Approve once");
  await long.click("Show all");
  expect(long.container.textContent).not.toContain("Show all");
  expect(long.container.textContent).toContain("Approve once");
  await long.click("Deny");
  expect(long.container.textContent).not.toContain("Approve once");
  expect(document.activeElement?.tagName).toBe("INPUT");
  await long.press(["Escape"]);
  expect(long.container.textContent).toContain("Approve once");
  await long.click("Deny");
  await long.press(["Enter"]);
  expect(long.sent.map(({ decision }) => decision)).toEqual(["deny"]);
});

it("names the request for a screen reader and describes Approve by its exact content", async () => {
  const { container, button } = await mount({ review });
  expect(
    container.querySelector('[role="group"]')?.getAttribute("aria-label"),
  ).toBe("Gardener wants to run a command");
  const id = button("Approve once").getAttribute("aria-describedby");
  expect(document.getElementById(id ?? "")?.textContent).toBe(
    "git add hello.js",
  );
});

it("a request too long to show says its size above its beginning and keeps Approve once", async () => {
  const { container, sent, settle, click } = await mount({
    review: { ...review, command: "x".repeat(300_000) },
  });
  await settle();
  expect(container.textContent).toContain(
    "This request is too long to show here in full",
  );
  await click("Approve once");
  expect(sent.map(({ decision }) => decision)).toEqual(["approve"]);
});

it("offers Always allow on the closed card, and only where a rule can be given", async () => {
  const offered = await mount({ review });
  await offered.settle();
  expect(offered.container.textContent).not.toContain("Hide details");
  expect(offered.container.textContent).toContain("Always allow…");
  // In the message, 4 is text, never a permission shortcut.
  await offered.press(["4"]);
  expect(offered.container.textContent).toContain("Approve once");
  act(() => {
    offered.button("Deny").focus();
  });
  await offered.press(["4"]);
  expect(offered.container.textContent).toContain("Back");
  expect(offered.sent).toEqual([]);
  await offered.click("Back");
  await offered.click("Always allow…");
  expect(offered.container.textContent).toContain("Back");
  expect(offered.sent).toEqual([]);
  const unoffered = await mount({
    review: { ...review, alwaysAllowUnavailableReason: "Not this one." },
  });
  await unoffered.settle();
  expect(unoffered.container.textContent).toContain("Approve once");
  expect(unoffered.container.textContent).not.toContain("Always allow…");
});
