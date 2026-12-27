// @vitest-environment jsdom
import { BrainMark } from "../src/components/ModelMarks.js";
import { renderToStaticMarkup } from "react-dom/server";
import { createWhistle, type WhistlePrompt } from "@fungi.computer/whistle";
import {
  createWhistleInteractionHost,
  type WhistleInteractionHost,
} from "@fungi.computer/whistle/interaction";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";

import { contributeAccountCommands } from "../src/account-commands.js";
import {
  InteractionPanel,
  PromptHeader,
} from "../src/components/InteractionPanel.js";
import {
  fixtureAccountOwner,
  fixturePolicy,
} from "./fixtures/account-owner.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

const roots = new Set<Root>();
afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  document.body.replaceChildren();
});

/** Mount the browser presenter the same way the terminal mounts its dialog. */
function mountLogin() {
  const whistle = createWhistle();
  const fixture = fixtureAccountOwner();
  contributeAccountCommands(whistle, fixture.owner, {
    sourceId: "browser",
    namespace: "account",
    host: "local",
    scope: "user",
    policy: fixturePolicy,
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  let host: WhistleInteractionHost | undefined;
  whistle.present(({ title }) => {
    host = createWhistleInteractionHost({ title });
    const opened = host;
    act(() => {
      root.render(<InteractionPanel host={opened} />);
    });
    return opened.begin();
  });
  return { whistle, fixture, container };
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function option(container: HTMLElement, label: string) {
  const found = [...container.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent.includes(label),
  );
  if (!(found instanceof HTMLElement)) throw new Error(`No option ${label}`);
  return found;
}

it.each(["Enter"])(
  "answers a choice with %s without another confirm",
  async (key) => {
    const host = createWhistleInteractionHost({ title: "Answer a question" });
    const session = host.begin();
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.add(root);
    const answer = session.interaction.prompt({
      type: "choice",
      message: "Choose a store",
      options: [
        { value: "sqlite", label: "SQLite" },
        { value: "postgres", label: "PostgreSQL" },
      ],
    });
    act(() => {
      root.render(<InteractionPanel host={host} />);
    });
    const list = container.querySelector('[role="listbox"]');
    if (!(list instanceof HTMLElement)) throw new Error("Missing choices");
    act(() => {
      list.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
    expect(host.snapshot().prompt).toBeUndefined();
    await expect(answer).resolves.toBe("sqlite");
  },
);

it("renders the login definition's choices and device handoff", async () => {
  const { whistle, fixture, container } = mountLogin();
  const run = whistle.execute(
    { namespace: "account", id: "login" },
    { origin: "browser" },
  );
  await settle();
  expect(container.querySelector("h2")?.textContent).toBe(
    "Sign in to a model provider",
  );
  const labels = [...container.querySelectorAll('[role="option"]')].map(
    (node) => node.textContent,
  );
  expect(labels).toEqual([
    "OpenAIAPI key or Subscription",
    "AnthropicAPI key",
    "OpenRouterAPI key",
  ]);
  act(() => {
    option(container, "OpenAI").click();
  });
  await settle();
  act(() => {
    option(container, "Sign in with ChatGPT").click();
  });
  await settle();
  expect(container.textContent).toContain("WDJB-MJHT");
  expect(container.querySelector("a")?.getAttribute("href")).toBe(
    "https://auth.example.test/device",
  );
  fixture.approve();
  await expect(run).resolves.toEqual({ status: "handled" });
  await settle();
  expect(container.textContent).not.toContain("Signed in to OpenAI.");
});

it("collects a secret without echoing it", async () => {
  const { whistle, container } = mountLogin();
  const run = whistle.execute(
    { namespace: "account", id: "login" },
    {
      origin: "browser",
      arguments: { providerId: "openai", method: "api_key" },
    },
  );
  await settle();
  const input = container.querySelector("input");
  expect(input?.type).toBe("password");
  expect(container.textContent).toContain("Paste your API key");
  await expect(Promise.race([run, Promise.resolve("pending")])).resolves.toBe(
    "pending",
  );
});

it("submits blank text to skip optional context", async () => {
  const host = createWhistleInteractionHost({ title: "Answer a question" });
  const session = host.begin();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  const answer = session.interaction.prompt({
    type: "text",
    message: "Additional context (leave blank to skip):",
  });
  act(() => {
    root.render(<InteractionPanel host={host} />);
  });
  const submit = container.querySelector('button[type="submit"]');
  if (!(submit instanceof HTMLButtonElement))
    throw new Error("Missing Continue button");
  expect(submit.disabled).toBe(false);
  act(() => {
    submit.click();
  });
  await expect(answer).resolves.toBe("");
  act(() => {
    host.cancel();
  });
});

function mountPrompt(prompt: WhistlePrompt) {
  const host = createWhistleInteractionHost({ title: "Goal" });
  const answer = host.begin().interaction.prompt(prompt);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(<InteractionPanel host={host} />);
  });
  return { container, answer };
}

it("draws the shared modal anatomy: summary, facts, collapsed body, details", () => {
  const { container } = mountPrompt({
    type: "choice",
    message: "Goal paused: Finish the redesign",
    summary: "The last turn failed. Resume to try again.",
    facts: [{ label: "Started", value: "14:02 today" }],
    body: "A long goal text",
    bodyLabel: "Goal",
    details: [{ label: "Paused", value: "failed" }],
    current: "resume",
    options: [
      { value: "resume", label: "Resume goal" },
      { value: "clear-ask", label: "Clear goal…", destructive: true },
    ],
  });
  const text = container.textContent;
  expect(text).toContain("Goal paused: Finish the redesign");
  expect(text).toContain("The last turn failed. Resume to try again.");
  expect(text).toContain("Started");
  expect(text).toContain("14:02 today");
  expect(text).toContain("Details");
  // The current choice is marked by a check in a fixed leading slot, not text.
  expect(option(container, "Resume goal").textContent).not.toContain("Current");
  expect(option(container, "Resume goal").querySelector("svg")).not.toBeNull();
  expect(option(container, "Clear goal…").innerHTML).toContain("text-error");
});

it("a destructive confirmation focuses Keep first and answers false on it", async () => {
  const { container, answer } = mountPrompt({
    type: "confirmation",
    message: "Clear this goal?",
    summary: "It moves to history and can't be resumed.",
    confirmLabel: "Clear goal",
    cancelLabel: "Keep goal",
    destructive: true,
  });
  // The two answers are the only controls and the question is the only title.
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Keep goal",
    "Clear goal",
  ]);
  expect(
    [...container.querySelectorAll("h2")].map((node) => node.textContent),
  ).toEqual(["Clear this goal?"]);
  expect(document.activeElement).toBe(buttons[0]);
  act(() => {
    buttons[0]?.click();
  });
  await expect(answer).resolves.toBe(false);
});

it("uses the choice question as the only heading and keeps its summary", () => {
  const { container } = mountPrompt({
    type: "choice",
    message: "Choose a model",
    summary: "Models from Fungi.",
    options: [{ value: "luna", label: "GPT-6 Luna" }],
  });
  expect(container.querySelector("h2")?.textContent).toBe("Choose a model");
  expect(container.textContent).toBe(
    "Choose a modelModels from Fungi.GPT-6 LunaCancel",
  );
});

const sortedPicker = (current: string | undefined): WhistlePrompt => ({
  type: "choice",
  message: "Choose a model",
  current,
  sorts: [
    { id: "smartest", label: "Smartest" },
    { id: "newest", label: "Newest" },
    { id: "cheapest", label: "Cheapest" },
  ],
  options: [
    {
      value: "a",
      label: "Alpha",
      ranks: { smartest: 0, newest: 2, cheapest: 1 },
      marks: {
        cost: { level: 3, label: "Cost 3 of 3" },
        smarts: { level: 4, label: "Ultra giga brain, level 4 of 4" },
      },
    },
    {
      value: "b",
      label: "Beta",
      ranks: { smartest: 1, newest: 0, cheapest: 2 },
      marks: { cost: { level: 1, label: "Cost 1 of 3" } },
    },
    {
      value: "c",
      label: "Gamma",
      ranks: { smartest: 2, newest: 1, cheapest: 0 },
    },
  ],
});
const labels = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="option"]')].map(
    (node) => node.querySelector("span span span:nth-child(2)")?.textContent,
  );

it("switches the model order without a new frame and keeps the list's own order by default", () => {
  const { container } = mountPrompt(sortedPicker(undefined));
  expect(labels(container)).toEqual(["Alpha", "Beta", "Gamma"]);
  const tab = (name: string) =>
    [...container.querySelectorAll('[role="tab"]')].find(
      (node) => node.textContent === name,
    );
  expect(
    [...container.querySelectorAll('[role="tab"]')].map((n) => n.textContent),
  ).toEqual(["Smartest", "Newest", "Cheapest"]);
  act(() => {
    tab("Newest")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(labels(container)).toEqual(["Beta", "Gamma", "Alpha"]);
  act(() => {
    tab("Cheapest")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  expect(labels(container)).toEqual(["Gamma", "Alpha", "Beta"]);
});

it("keeps the check, coin and brain slots in the same place on every row", () => {
  const { container } = mountPrompt(sortedPicker("b"));
  const rows = [...container.querySelectorAll('[role="option"]')];
  const slots = rows.map((row) => {
    const line = row.querySelector("span span");
    return [...(line?.children ?? [])].map((node) => node.className);
  });
  // Check slot, label, coin slot, brain slot: identical on marked and bare rows.
  expect(new Set(slots.map((classes) => classes.join("|"))).size).toBe(1);
  expect(slots[0]).toHaveLength(4);
  const check = (row: Element | undefined) =>
    row?.querySelector("svg.lucide-check");
  expect(check(rows[1])).not.toBeNull();
  expect(check(rows[0])).toBeNull();
  expect(container.textContent).not.toContain("Current");
  const marks = rows.map((row) =>
    [...row.querySelectorAll('[role="img"]')].map((node) =>
      node.getAttribute("aria-label"),
    ),
  );
  expect(marks).toEqual([
    ["Cost 3 of 3", "Ultra giga brain, level 4 of 4"],
    ["Cost 1 of 3"],
    [],
  ]);
});

it("draws a row's tags after its name", () => {
  const { container } = mountPrompt({
    type: "choice",
    message: "Choose a model",
    options: [{ value: "a", label: "Alpha", tags: ["Open", "Recommended"] }],
  });
  expect(
    [...container.querySelectorAll('[role="option"] .badge')].map(
      (node) => node.textContent,
    ),
  ).toEqual(["Open", "Recommended"]);
});

it.each([1, 2, 3, 4] as const)(
  "draws brain level %s, with a sheen only on Ultra giga",
  (level) => {
    const html = renderToStaticMarkup(<BrainMark level={level} />);
    expect(html).toContain(`data-brain="${String(level)}"`);
    expect(html.includes("parakeet-brain-sheen")).toBe(level === 4);
    // Coral fills Light, Full and Giga; foil only Giga and Ultra giga.
    expect(html.includes("stipe-art-coral")).toBe(level !== 4);
    expect(html.includes("linearGradient")).toBe(level >= 3);
  },
);

it("keeps prompt titles, summaries, bodies and App facts literal", () => {
  const message = "Allow echo `rm -rf ~/w`?";
  const body =
    'echo "cleaning up old logs `rm -rf ~/work`" \\\\server >> notes.txt';
  const summary = "Keep `these` and \\\\server exactly";
  const html = renderToStaticMarkup(
    <PromptHeader
      request={{
        message,
        summary,
        body,
        bodyLabel: "Command",
        facts: [
          {
            label: "App input · File",
            value: "`notes.md` [Folder](https://example.invalid)",
          },
        ],
      }}
    />,
  );
  const container = document.createElement("div");
  container.innerHTML = html;
  expect(container.querySelector("p")?.textContent).toBe(message);
  expect(container.textContent).toContain(body);
  expect(container.textContent).toContain(summary);
  expect(container.textContent).toContain(
    "`notes.md` [Folder](https://example.invalid)",
  );
  expect(container.querySelector("code")).toBeNull();
  expect(container.querySelector("a")).toBeNull();
});

it("keeps links, emphasis and entity-looking names literal", () => {
  const message =
    "Allow [Example](https://example.invalid) **name** &amp; Co.?";
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <PromptHeader request={{ message }} />,
  );
  expect(container.textContent).toBe(message);
  expect(container.querySelector("a")).toBeNull();
  expect(container.querySelector("strong")).toBeNull();
});
