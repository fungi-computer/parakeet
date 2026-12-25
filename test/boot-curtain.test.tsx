// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import {
  BootCurtainHost,
  BootCurtainMessage,
} from "../src/components/BootCurtain.js";
import { liftBootCurtain } from "../src/components/boot-curtain-store.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

// jsdom has no matchMedia; the curtain reads the reduced-motion preference.
let reducedMotion = false;
class FakeMediaQuery extends EventTarget implements MediaQueryList {
  readonly matches = reducedMotion;
  readonly media = "(prefers-reduced-motion: reduce)";
  onchange = null;
  addListener = vi.fn();
  removeListener = vi.fn();
}
Object.defineProperty(window, "matchMedia", {
  configurable: true,
  value: () => new FakeMediaQuery(),
});

const roots = new Set<Root>();
afterEach(() => {
  reducedMotion = false;
  for (const root of roots) {
    act(() => {
      root.unmount();
    });
  }
  roots.clear();
  document.body.replaceChildren();
});

function mount(node: React.ReactNode): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(node);
  });
  return container;
}

function Journey({ step }: { step: number }) {
  return (
    <>
      <BootCurtainHost initialMessage="Getting things ready" />
      {step === 1 ? <BootCurtainMessage message="Signing you in" /> : null}
      {step === 2 ? <BootCurtainMessage message="Opening your Team" /> : null}
      {step === 3 ? (
        <BootCurtainMessage message="Opening your desktop" />
      ) : null}
    </>
  );
}

async function settle(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function shownCopy(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".boot-curtain-line")]
    .filter((line) => !line.hasAttribute("data-leaving"))
    .map((line) => line.textContent);
}

it("is one labelled status with the step's copy and the live mascot, and no loader", async () => {
  const container = mount(<Journey step={1} />);
  await settle(0);
  const curtain = container.querySelectorAll("[data-boot-curtain]");
  expect(curtain).toHaveLength(1);
  expect(curtain[0]?.getAttribute("role")).toBe("status");
  expect(shownCopy(container)).toEqual(["Signing you in"]);
  expect(container.querySelector(".boot-curtain-face")).not.toBeNull();
  expect(container.querySelector(".caps-loader")).toBeNull();
});

it("keeps the same curtain and avatar nodes while steps hand over and the copy changes in place", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(<Journey step={1} />);
  });
  await settle(0);
  const curtain = container.querySelector("[data-boot-curtain]");
  const face = container.querySelector(".boot-curtain-face");
  const stage = container.querySelector(".boot-curtain-stage");
  expect(face).not.toBeNull();
  for (const [step, copy] of [
    [2, "Opening your Team"],
    [3, "Opening your desktop"],
  ] as const) {
    act(() => {
      root.render(<Journey step={step} />);
    });
    await settle(0);
    expect(container.querySelector("[data-boot-curtain]")).toBe(curtain);
    expect(container.querySelector(".boot-curtain-face")).toBe(face);
    expect(container.querySelector(".boot-curtain-stage")).toBe(stage);
    expect(shownCopy(container)).toEqual([copy]);
  }
  // A step that unmounts just before the next mounts leaves no gap.
  act(() => {
    root.render(<Journey step={0} />);
  });
  await settle(40);
  expect(container.querySelector("[data-boot-curtain]")).toBe(curtain);
  act(() => {
    root.render(<Journey step={3} />);
  });
  await settle(400);
  expect(container.querySelector("[data-boot-curtain]")).toBe(curtain);
  expect(curtain?.hasAttribute("data-leaving")).toBe(false);
});

it("lifts only after the last step ends and nothing claimed it again", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(<Journey step={3} />);
  });
  await settle(0);
  const leaving: string[] = [];
  const left = new MutationObserver((changes) => {
    for (const { target } of changes)
      if (target instanceof Element && target.hasAttribute("data-leaving"))
        leaving.push("leaving");
  });
  left.observe(container, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-leaving"],
  });
  act(() => {
    root.render(<Journey step={0} />);
  });
  // The fade lasts 220 ms, which one late timer can pass over, so the page
  // keeps the record: the curtain was marked as leaving before it went.
  await settle(300);
  await settle(400);
  left.disconnect();
  expect(leaving).toEqual(["leaving"]);
  expect(container.querySelector("[data-boot-curtain]")).toBeNull();
});

it("keeps the showing copy while a Suspense-style claim with no message holds the curtain", async () => {
  const container = mount(
    <>
      <BootCurtainHost initialMessage="Getting things ready" />
      <BootCurtainMessage message="Opening your Team" />
      <BootCurtainMessage />
    </>,
  );
  await settle(0);
  expect(shownCopy(container)).toEqual(["Opening your Team"]);
});

it("turns the head toward the pointer, and holds still under reduced motion", async () => {
  const look = async () => {
    const container = mount(<Journey step={1} />);
    await settle(0);
    window.dispatchEvent(
      new PointerEvent("pointermove", { clientX: 900, clientY: 100 }),
    );
    await settle(60);
    const live = container.querySelector<HTMLElement>(".boot-curtain-live");
    return live?.style.getPropertyValue("--look-x") ?? "";
  };
  expect(await look()).not.toBe("");
  document.body.replaceChildren();
  reducedMotion = true;
  expect(await look()).toBe("");
});

it("draws one curtain even when a second host is mounted, as Tourtois does inside the Hub", async () => {
  const container = mount(
    <>
      <BootCurtainHost />
      <BootCurtainHost />
      <BootCurtainMessage message="Opening your desktop" />
    </>,
  );
  await settle(0);
  expect(container.querySelectorAll("[data-boot-curtain]")).toHaveLength(1);
});

it("drops the curtain at once on a page that never claims it, with no hand-off wait or fade", async () => {
  const container = mount(
    <BootCurtainHost initialMessage="Getting things ready" />,
  );
  await settle(0);
  expect(container.querySelector("[data-boot-curtain]")).toBeNull();
});

it("draws no curtain on a document whose first frame is not one, until a step claims it", async () => {
  const container = mount(
    <BootCurtainHost
      initialMessage="Getting things ready"
      staticFirstFrame={false}
    />,
  );
  expect(container.querySelector("[data-boot-curtain]")).toBeNull();
  await settle(0);
  expect(container.querySelector("[data-boot-curtain]")).toBeNull();
});

it("starts a later wait on such a document from the document's own copy, never an empty line", async () => {
  const claimed = mount(
    <>
      <BootCurtainHost
        initialMessage="Getting things ready"
        staticFirstFrame={false}
      />
      <BootCurtainMessage />
    </>,
  );
  await settle(0);
  expect(shownCopy(claimed)).toEqual(["Getting things ready"]);
});

it("arrives over the page a person was on, with its own copy from the first frame", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(<Journey step={0} />);
  });
  await settle(0);
  expect(container.querySelector("[data-boot-curtain]")).toBeNull();
  act(() => {
    root.render(<Journey step={1} />);
  });
  const curtain = container.querySelector("[data-boot-curtain]");
  expect(curtain?.hasAttribute("data-arriving")).toBe(true);
  expect(
    [...container.querySelectorAll(".boot-curtain-line")].map(
      (line) => line.textContent,
    ),
  ).toEqual(["Signing you in"]);
});

it("takes over the document's own curtain without arriving again", async () => {
  const container = mount(<Journey step={1} />);
  await settle(0);
  expect(
    container
      .querySelector("[data-boot-curtain]")
      ?.hasAttribute("data-arriving"),
  ).toBe(false);
});

it("lifts at once when the last step ends in failure", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(<Journey step={1} />);
  });
  await settle(0);
  expect(container.querySelector("[data-boot-curtain]")).not.toBeNull();
  act(() => {
    liftBootCurtain();
    root.render(<Journey step={0} />);
  });
  await settle(0);
  expect(container.querySelector("[data-boot-curtain]")).toBeNull();
});

it("keeps its shared store under a versioned name", async () => {
  mount(<BootCurtainHost />);
  await settle(0);
  expect(globalThis.fungiBootCurtainStore_v1).toBeDefined();
});
