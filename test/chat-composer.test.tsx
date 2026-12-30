// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as Redacted from "effect/Redacted";
import { PromptImageError } from "../src/core/prompt-image-fit.js";

import { createParakeetInteractions } from "../src/commands/interactions.js";
import type { SlashCommandController } from "../src/commands/use-slash-commands.js";
import {
  ChatComposer,
  sessionReadout,
} from "../src/components/ChatComposer.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

const roots = new Set<Root>();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  act(() => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  document.body.replaceChildren();
});

function renderComposer(
  status: "idle" | "sending" = "idle",
  draft = "Inspect it",
  model?: import("../src/components/ChatComposer.js").ChatComposerModel,
  usage?: import("../src/components/ChatComposer.js").ChatComposerUsage,
  context?: import("@fungi.computer/session-wire").SessionContext,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  const onSend = vi.fn();
  const onAbort = vi.fn();
  const textareaRef = createRef<HTMLTextAreaElement>();
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        draft={draft}
        model={model}
        usage={usage}
        context={context}
        onAbort={onAbort}
        onChange={vi.fn()}
        onSend={onSend}
        status={status}
        viewState={{ kind: "idle" }}
        textareaRef={textareaRef}
      />,
    );
  });
  document.body.append(container);
  const textarea = container.querySelector("textarea");
  if (!(textarea instanceof HTMLTextAreaElement))
    throw new Error("Chat composer textarea is unavailable");
  return { container, onAbort, onSend, textarea };
}

it("keeps prompt copy sans on the composer surface, with one Caps send key", () => {
  const active = renderComposer("sending", "");
  const surface = active.container.querySelector<HTMLElement>(".caps-composer");
  const keys = active.container.querySelectorAll(".caps-send-action");

  expect(active.textarea.classList.contains("font-sans")).toBe(true);
  expect(active.textarea.classList.contains("font-mono")).toBe(false);
  expect(surface?.className).not.toContain("aura");
  expect(active.textarea.closest(".caps-composer-input")?.parentElement).toBe(
    surface,
  );
  expect(keys).toHaveLength(1);
  expect(keys[0]?.className).toContain("caps-keycap-button");
  expect(keys[0]?.closest(".caps-composer-bar")).not.toBeNull();
});

it("never draws an admission refusal as text between the thread and the composer", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        draft="Keep this second draft"
        admissionError="queue_full"
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).not.toContain("already queued");
});

function enter(textarea: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key: "Enter",
    ...init,
  });
  act(() => {
    textarea.dispatchEvent(event);
  });
  return event;
}

it("says Message in the empty composer, names the Agent when told, and keeps the slash hint out of the placeholder", () => {
  const placeholderOf = (placeholder?: string) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    roots.add(root);
    act(() => {
      root.render(
        <ChatComposer
          queuedRecall={undefined}
          draft=""
          onAbort={vi.fn()}
          onChange={vi.fn()}
          onSend={vi.fn()}
          placeholder={placeholder}
          status="idle"
          viewState={{ kind: "idle" }}
          textareaRef={createRef<HTMLTextAreaElement>()}
        />,
      );
    });
    return container.querySelector("textarea")?.placeholder;
  };
  expect(placeholderOf()).toBe("Message agent…");
  expect(placeholderOf("Message Moss…")).toBe("Message Moss…");
});

it("keeps IME, normal Enter, and Shift+Enter submission semantics", () => {
  const idle = renderComposer();
  const nativeComposing = enter(idle.textarea, { isComposing: true });
  expect(idle.onSend).not.toHaveBeenCalled();
  expect(nativeComposing.defaultPrevented).toBe(false);

  const composing = enter(idle.textarea, { keyCode: 229 });
  expect(idle.onSend).not.toHaveBeenCalled();
  expect(composing.defaultPrevented).toBe(false);

  const normal = enter(idle.textarea);
  expect(idle.onSend).toHaveBeenCalledExactlyOnceWith("steer");
  expect(normal.defaultPrevented).toBe(true);

  const shifted = enter(idle.textarea, { shiftKey: true });
  expect(idle.onSend).toHaveBeenCalledTimes(1);
  expect(shifted.defaultPrevented).toBe(false);

  const busy = renderComposer("sending", "");
  const action = busy.container.querySelector<HTMLButtonElement>(
    '[aria-label="Stop current turn"]',
  );
  act(() => {
    action?.click();
  });
  expect(busy.onAbort).toHaveBeenCalledTimes(1);
});

/** A device as its media queries describe it; unnamed queries do not match. */
function device(...matching: string[]) {
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: matching.includes(media),
    media,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

const windowsAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const galaxyAgent =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";

function browser(userAgent: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
}

it("sends on Enter on a touchscreen PC whose primary pointer is coarse", () => {
  browser(windowsAgent);
  device("(pointer: coarse)", "(any-pointer: fine)", "(any-hover: hover)");

  const laptop = renderComposer();
  const enterKey = enter(laptop.textarea);

  expect(enterKey.defaultPrevented).toBe(true);
  expect(laptop.onSend).toHaveBeenCalledExactlyOnceWith("steer");
});

it("leaves Enter to insert a newline on a phone that claims a mouse", () => {
  browser(galaxyAgent);
  device("(pointer: coarse)", "(any-pointer: fine)", "(any-hover: hover)");

  const phone = renderComposer();
  const enterKey = enter(phone.textarea);

  expect(phone.onSend).not.toHaveBeenCalled();
  expect(enterKey.defaultPrevented).toBe(false);
});

it("sends once when Enter is held down", () => {
  const idle = renderComposer();
  enter(idle.textarea);
  enter(idle.textarea, { repeat: true });
  expect(idle.onSend).toHaveBeenCalledTimes(1);
});

it("submits the send button as steer without passing its click event", () => {
  const idle = renderComposer();
  const action = idle.container.querySelector<HTMLButtonElement>(
    '[aria-label="Send message"]',
  );
  expect(action?.disabled).toBe(false);
  expect(action?.className).toContain("caps-keycap-button");
  expect(action?.dataset.sendState).toBe("ready");
  act(() => {
    action?.click();
  });
  expect(idle.onSend).toHaveBeenCalledExactlyOnceWith("steer");
});

it("keeps the empty Send action readable and disabled", () => {
  const idle = renderComposer("idle", "");
  const action = idle.container.querySelector<HTMLButtonElement>(
    '[aria-label="Send message"]',
  );
  expect(action?.disabled).toBe(true);
  expect(action?.classList.contains("caps-keycap-button")).toBe(true);
  expect(action?.dataset.sendState).toBe("empty");
  act(() => {
    action?.click();
  });
  expect(idle.onSend).not.toHaveBeenCalled();
});

it("keeps composing during an active run and routes follow-ups through the one submit path", () => {
  const active = renderComposer("sending");
  expect(active.textarea.disabled).toBe(false);
  // A draft turns the running composer's one key into Queue, as Enter does;
  // Stop is not beside it.
  expect(
    active.container.querySelector('[aria-label="Stop current turn"]'),
  ).toBeNull();
  const followUp = active.container.querySelector<HTMLButtonElement>(
    '[aria-label="Queue follow-up"]',
  );
  act(() => {
    followUp?.click();
  });
  expect(active.onSend).toHaveBeenCalledExactlyOnceWith("followUp");
  expect(active.onAbort).not.toHaveBeenCalled();
  const event = enter(active.textarea);
  expect(event.defaultPrevented).toBe(true);
  expect(active.onSend).toHaveBeenCalledTimes(2);
  expect(active.onSend).toHaveBeenLastCalledWith("followUp");
});

it("turns the one Send key into Stop while a run works, without an Agent avatar", () => {
  const busy = renderComposer("sending", "");
  const stop = busy.container.querySelector<HTMLButtonElement>(
    '[aria-label="Stop current turn"]',
  );
  expect(stop?.disabled).toBe(false);
  expect(stop?.dataset.sendState).toBe("busy");
  expect(busy.container.querySelectorAll("button")).toHaveLength(1);
  expect(busy.container.querySelector("canvas, img")).toBeNull();

  const idle = renderComposer();
  expect(idle.container.querySelector("canvas, img")).toBeNull();
});

it("announces a running tool in one word, without the tool's name", () => {
  expect(sessionReadout("idle", { kind: "running_tool", tool: "read" })).toBe(
    "executing",
  );
});

it.each([
  [{ kind: "waiting_for_you" }, "waiting for you"],
  [{ kind: "error", cause: "Prompt failed" }, "failed"],
  [{ kind: "idle" }, ""],
  [{ kind: "running_tool", tool: "read" }, ""],
  [{ kind: "connecting" }, ""],
  [{ kind: "disconnected", cause: "Watch lost" }, ""],
  [{ kind: "responding" }, ""],
  [{ kind: "thinking" }, ""],
  [{ kind: "compacting", trigger: "manual" }, ""],
  [{ kind: "queued", queuedCommandId: "queued-1", runningWork: null }, ""],
  [{ kind: "cancelling" }, ""],
  [
    {
      kind: "retrying",
      attempt: 1,
      maxAttempts: 3,
      cause: "Busy",
      nextRetryAt: 0,
    },
    "",
  ],
] satisfies readonly (readonly [
  import("../src/conversation.js").ParakeetSessionViewState,
  string,
])[])("keeps attention status accessible for %j", (viewState, label) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        viewState={viewState}
        waitingOnYou
        status="sending"
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  expect(container.querySelector(".parakeet-composer-row")?.textContent).toBe(
    label,
  );
  if (label !== "") {
    const caption = container.querySelector(".composer-attention-label");
    expect(caption?.textContent).toBe(label);
    // Actual narrow visibility belongs to the four-width browser contract.
    expect(caption?.closest(".parakeet-composer-status")).not.toBeNull();
    expect(
      caption?.closest(".parakeet-composer-busy-slot"),
      "the attention dot takes the busy dot's place, adding none beside it",
    ).not.toBeNull();
    expect(container.querySelector(".parakeet-composer-busy")).toBeNull();
    expect(
      caption?.closest(".parakeet-composer-trailing"),
      "the status dot belongs beside usage and Send, never between keys",
    ).not.toBeNull();
  }
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        viewState={viewState}
        status="sending"
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        showFooter={false}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  expect(container.querySelector(".parakeet-composer-row")).toBeNull();
  expect(container.querySelector(".composer-attention-label")).toBeNull();
  expect(container.querySelectorAll(".caps-send-action")).toHaveLength(1);
  expect(
    container.querySelector(".caps-composer-bar > .caps-send-action"),
  ).not.toBeNull();
});

it("shows the catalog's friendly model name, never its transport address", () => {
  const { container } = renderComposer("idle", "Keep this draft", {
    provider: "openai",
    model: "gpt-6.3-astra",
  });
  const key = container.querySelector<HTMLButtonElement>(
    "button.parakeet-composer-model-key",
  );
  expect(key?.textContent).toBe("GPT-6.3 Astra");
  expect(key?.classList.contains("caps-keycap-button")).toBe(true);
  expect(key?.querySelector(".lucide-chevron-down")).not.toBeNull();
  expect(key?.title).toBe("GPT-6.3 Astra · Settings");
  expect(key?.disabled).toBe(false);
  expect(
    container.querySelector(".parakeet-composer-row")?.textContent,
  ).not.toContain("openai/");
});

it("shows usage once, keeping the context count out of the row readout", () => {
  const { container } = renderComposer(
    "idle",
    "",
    undefined,
    { tokens: 686, cost: 0.00018 },
    { tokens: 686, window: null },
  );
  expect(
    container.querySelector(".parakeet-composer-readout")?.textContent,
  ).toBe("686 tok · <$0.01");
});

it.each([
  { window: 200_000, expected: "12K/200K" },
  { window: null, expected: "12K" },
])(
  "keeps context $expected in Settings, not in the usage readout",
  ({ window, expected }) => {
    const { container } = renderComposer("idle", "", undefined, undefined, {
      tokens: 12_345,
      window,
    });
    expect(container.querySelector(".parakeet-composer-readout")).toBeNull();
    const settings = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Session settings"]',
    );
    expect(settings).not.toBeNull();
    act(() => settings?.click());
    expect(
      container.querySelector('[title="Context used / model context"]')
        ?.textContent,
    ).toContain(expected);
  },
);

it("keeps one key in the same place as a run starts and ends", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  const render = (status: "idle" | "sending") => {
    act(() => {
      root.render(
        <ChatComposer
          queuedRecall={undefined}
          draft=""
          onAbort={vi.fn()}
          onChange={vi.fn()}
          onSend={vi.fn()}
          status={status}
          viewState={{ kind: "idle" }}
          textareaRef={createRef<HTMLTextAreaElement>()}
        />,
      );
    });
  };
  render("idle");
  const send = container.querySelector('[aria-label="Send message"]');
  render("sending");
  const stop = container.querySelector('[aria-label="Stop current turn"]');
  expect(stop).toBe(send);
  expect(container.querySelectorAll("button")).toHaveLength(1);
});

it("shows images riding with the draft above the text", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSend = vi.fn();
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={{
          images: [{ type: "image", mimeType: "image/png", data: "AAAA" }],
          recallState: { kind: "idle" },
          recall: () => Promise.resolve("empty"),
        }}
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={onSend}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  const image = container.querySelector<HTMLImageElement>(
    ".caps-composer-attachments img",
  );
  expect(image?.alt).toBe("Attached image 1");
  expect(image?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  expect(
    container.querySelector<HTMLButtonElement>('[aria-label="Send message"]')
      ?.disabled,
  ).toBe(false);
  await act(async () => {
    container
      .querySelector<HTMLButtonElement>('[aria-label="Send message"]')
      ?.click();
    await Promise.resolve();
  });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("steer");
});

it.each([
  [0, "0 tok"],
  [2, "2 tok"],
  [49, "49 tok"],
  [999, "999 tok"],
  [1000, "1.0K"],
  [1200, "1.2K"],
  [12500, "12.5K"],
])("shows %i tokens in the footer as %s", (tokens, expected) => {
  const { container } = renderComposer("idle", "Keep this draft", undefined, {
    tokens,
    cost: 0,
  });
  expect(
    container.querySelector(".parakeet-composer-row")?.textContent,
  ).toContain(expected);
});

it("offers Attach only when the host takes images, and removes one in place", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  const onImagesChange = vi.fn();
  const images = [
    { type: "image" as const, mimeType: "image/png", data: "AAAA" },
    { type: "image" as const, mimeType: "image/png", data: "BBBB" },
  ];
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={{
          images,
          recallState: { kind: "idle" },
          recall: () => Promise.resolve("empty"),
        }}
        onImagesChange={onImagesChange}
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  const attach = container.querySelector('[aria-label="Attach images"]');
  expect(attach?.classList.contains("caps-keycap-button")).toBe(true);
  expect(
    container.querySelector<HTMLInputElement>('input[type="file"]')?.accept,
  ).toBe("image/png,image/jpeg,image/gif,image/webp");
  const remove = container.querySelector<HTMLButtonElement>(
    '[aria-label="Remove attached image 1"]',
  );
  expect(remove?.classList.contains("caps-icon-button")).toBe(true);
  expect(remove?.classList.contains("btn-outline")).toBe(true);
  expect(remove?.classList.contains("btn-xs")).toBe(true);
  act(() => {
    remove?.click();
  });
  expect(onImagesChange).toHaveBeenCalledExactlyOnceWith([images[1]]);

  const visitor = renderComposer();
  expect(
    visitor.container.querySelector('[aria-label="Attach images"]'),
  ).toBeNull();
});

it.each([false, true])("routes the model key (%s)", (available) => {
  const store = createParakeetInteractions();
  const runCommand = vi.fn();
  const slash: SlashCommandController = {
    completion: { kind: "none" },
    open: false,
    selected: 0,
    hints: [],
    interactions: store.snapshot(),
    store,
    awaiting: { items: [], position: 0, total: 0 },
    move: () => false,
    highlight: () => undefined,
    complete: () => false,
    dismiss: () => false,
    submit: () => undefined,
    submitNow: () => undefined,
    choose: () => undefined,
    available: (alias) => available && alias === "model",
    registered: (alias) => alias === "model",
    runCommand,
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        draft="Keep this draft"
        model={{ provider: "openai", model: "gpt-6-astra" }}
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
        slash={slash}
      />,
    );
  });
  const key = container.querySelector<HTMLButtonElement>(
    "button.parakeet-composer-model-key",
  );
  expect(key?.classList.contains("caps-keycap-button")).toBe(true);
  act(() => {
    key?.click();
  });
  if (available) {
    expect(runCommand).toHaveBeenCalledExactlyOnceWith("model");
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector("textarea")?.value).toBe("Keep this draft");
    return;
  }
  expect(runCommand).not.toHaveBeenCalled();
  expect(key?.getAttribute("aria-expanded")).toBe("true");
  expect(container.querySelector('[role="dialog"]')?.textContent).toContain(
    "GPT-6 Astra",
  );
  expect(container.querySelector("textarea")?.value).toBe("Keep this draft");
  act(() => {
    key?.click();
  });
  expect(key?.getAttribute("aria-expanded")).toBe("false");
  expect(container.querySelector("textarea")?.value).toBe("Keep this draft");
});

it("keeps the model key's place while a new chat's models load", () => {
  const runCommand = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
        slash={{
          ...toastingSlash(() => false),
          registered: (alias) => alias === "model",
          runCommand,
        }}
      />,
    );
  });
  const key = container.querySelector<HTMLButtonElement>(
    "button.parakeet-composer-model-key",
  );
  expect(key?.textContent).toBe("Model");
  act(() => {
    key?.click();
  });
  expect(runCommand).toHaveBeenCalledExactlyOnceWith("model");
});

it.each([
  [false, ""],
  [true, "waiting for you"],
] as const)(
  "a turn that simply ended reads waiting for you only while a person's item is open (open item: %s)",
  (waitingOnYou, label) => {
    const container = document.createElement("div");
    const root = createRoot(container);
    roots.add(root);
    act(() => {
      root.render(
        <ChatComposer
          queuedRecall={undefined}
          viewState={{ kind: "waiting_for_you" }}
          waitingOnYou={waitingOnYou}
          status="idle"
          draft=""
          onAbort={vi.fn()}
          onChange={vi.fn()}
          onSend={vi.fn()}
          textareaRef={createRef<HTMLTextAreaElement>()}
        />,
      );
    });
    expect(
      container.querySelector(".composer-attention-label")?.textContent ?? "",
    ).toBe(label);
    expect(container.textContent).not.toContain(
      waitingOnYou ? "idle" : "waiting for you",
    );
  },
);

/** Slash controls whose only live part is the toast. */
function toastingSlash(toast: () => boolean): SlashCommandController {
  const store = createParakeetInteractions();
  return {
    completion: { kind: "none" },
    open: false,
    selected: 0,
    hints: [],
    interactions: store.snapshot(),
    store: { ...store, toast },
    awaiting: { items: [], position: 0, total: 0 },
    move: () => false,
    highlight: () => undefined,
    complete: () => false,
    dismiss: () => false,
    submit: () => undefined,
    submitNow: () => undefined,
    choose: () => undefined,
    available: () => false,
    registered: () => false,
    runCommand: () => undefined,
  };
}

it.each([
  {
    mimeType: "image/jpeg",
    bytes: new Uint8Array([98, 97, 100]),
    message: "The browser could not decode the attached image.",
  },
  {
    mimeType: "image/gif",
    bytes: new Uint8Array(2 * 1024 * 1024),
    message: "The browser could not decode the attached image.",
  },
])(
  "reports an unfittable $mimeType once as a toast and keeps it out of the draft",
  async ({ mimeType, bytes, message }) => {
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const decodeCause = new Error("invalid image");
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = vi.fn().mockRejectedValue(decodeCause);
      },
    );
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn().mockReturnValue("blob:prompt-image"),
      revokeObjectURL: vi.fn(),
    });
    const toast = vi.fn(() => true);
    const slash = toastingSlash(toast);
    const container = document.createElement("div");
    const root = createRoot(container);
    roots.add(root);
    const onImagesChange = vi.fn();
    const onSend = vi.fn();
    act(() => {
      root.render(
        <ChatComposer
          queuedRecall={{
            images: undefined,
            recallState: { kind: "idle" },
            recall: () => Promise.resolve("empty"),
          }}
          draft="Keep this draft"
          onAbort={vi.fn()}
          onChange={vi.fn()}
          onSend={onSend}
          onImagesChange={onImagesChange}
          status="idle"
          viewState={{ kind: "idle" }}
          textareaRef={createRef<HTMLTextAreaElement>()}
          slash={slash}
        />,
      );
    });
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]');
    if (input === null) throw new Error("Missing attachment input");
    Object.defineProperty(input, "files", {
      value: [new File([bytes], "attachment", { type: mimeType })],
    });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      variant: "error",
      message,
    });
    expect(logged).toHaveBeenCalledTimes(1);
    const loggedError: unknown = logged.mock.calls[0]?.[1];
    if (!Redacted.isRedacted(loggedError))
      throw new Error("Missing redacted image failure");
    const failure = Redacted.value(loggedError);
    expect(failure).toBeInstanceOf(PromptImageError);
    if (!(failure instanceof PromptImageError))
      throw new Error("Missing typed image failure");
    expect(failure.code).toBe("decode");
    expect(failure.cause).toBe(decodeCause);
    expect(logged.mock.calls[0]?.[0]).toContain(
      `fit prompt images (${failure.code})`,
    );
    expect(onImagesChange).not.toHaveBeenCalled();
    expect(onSend).not.toHaveBeenCalled();
    expect(container.querySelector("textarea")?.value).toBe("Keep this draft");
    expect(container.textContent).not.toContain(message);
  },
);

it("finishes fitting before submitting the draft and keeps repeat Send from racing it", async () => {
  let decoded: (() => void) | undefined;
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn().mockReturnValue("blob:prompt-image"),
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      naturalWidth = 4000;
      naturalHeight = 3000;
      decode = () =>
        new Promise<void>((resolve) => {
          decoded = resolve;
        });
    },
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        readonly width: number,
        readonly height: number,
      ) {}
      getContext() {
        return { drawImage: () => undefined };
      }
      convertToBlob() {
        return {
          type: "image/webp",
          size: 3,
          arrayBuffer: () => Promise.resolve(new Uint8Array(3).buffer),
        };
      }
    },
  );
  let images: import("@fungi.computer/session-wire").PromptCommand["images"] = [
    { type: "image", mimeType: "image/jpeg", data: "AAAA".repeat(400_000) },
  ];
  const onSend = vi.fn(() => {
    expect(images?.[0]?.data).toBe("AAAA");
  });
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={{
          images,
          recallState: { kind: "idle" },
          recall: () => Promise.resolve("empty"),
        }}
        draft={"x".repeat(256 * 1024)}
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={onSend}
        onImagesChange={(next) => {
          images = next;
        }}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  const send = container.querySelector<HTMLButtonElement>(
    '[aria-label="Send message"]',
  );
  act(() => {
    send?.click();
    send?.click();
  });
  expect(onSend).not.toHaveBeenCalled();
  await vi.waitFor(() => {
    expect(decoded).toBeDefined();
  });
  await act(async () => {
    decoded?.();
    await vi.waitFor(() => {
      expect(onSend).toHaveBeenCalled();
    });
  });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("steer");
});

/** A decoder that waits until the test lets each picture through. */
function heldDecoder() {
  const held: (() => void)[] = [];
  vi.stubGlobal("URL", {
    createObjectURL: vi.fn().mockReturnValue("blob:prompt-image"),
    revokeObjectURL: vi.fn(),
  });
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      naturalWidth = 400;
      naturalHeight = 300;
      decode = () => new Promise<void>((resolve) => held.push(resolve));
    },
  );
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return { drawImage: () => undefined, fillRect: () => undefined };
      }
      convertToBlob() {
        return {
          type: "image/webp",
          size: 3,
          arrayBuffer: () => Promise.resolve(new Uint8Array(3).buffer),
        };
      }
    },
  );
  return async () => {
    await act(async () => {
      for (let turn = 0; turn < 20; turn += 1) {
        held.splice(0).forEach((decoded) => {
          decoded();
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });
  };
}

function pictureComposer() {
  let images: import("@fungi.computer/session-wire").PromptCommand["images"];
  let draft = "";
  const toast = vi.fn(() => true);
  const slash = toastingSlash(toast);
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  const textareaRef = createRef<HTMLTextAreaElement>();
  const setImages = (next: typeof images) => {
    images = next;
    render();
  };
  function render() {
    root.render(
      <ChatComposer
        queuedRecall={{
          images,
          recallState: { kind: "idle" },
          recall: () => Promise.resolve("empty"),
        }}
        draft={draft}
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        onImagesChange={setImages}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={textareaRef}
        slash={slash}
      />,
    );
  }
  act(render);
  return {
    toast,
    rows: () =>
      [...container.querySelectorAll(".composer-files li")].map(
        (row) => row.textContent,
      ),
    send: () => {
      const key =
        container.querySelector<HTMLButtonElement>(".composer-send-key");
      if (key === null) throw new Error("No send key");
      return key;
    },
    enter: () => {
      act(() => {
        container
          .querySelector("textarea")
          ?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
      });
    },
    count: () => images?.length ?? 0,
    type: (text: string) => {
      draft = text;
      act(render);
    },
    pick: (...names: string[]) => {
      const input =
        container.querySelector<HTMLInputElement>('input[type="file"]');
      if (input === null) throw new Error("Missing attachment input");
      expect(input.multiple).toBe(true);
      Object.defineProperty(input, "files", {
        configurable: true,
        value: names.map(
          (name) => new File(["x"], name, { type: "image/jpeg" }),
        ),
      });
      act(() => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    },
  };
}

it("keeps every picture of a second pick made while the first is resizing", async () => {
  const resize = heldDecoder();
  const view = pictureComposer();
  view.pick("one.jpg", "two.jpg");
  view.pick("three.jpg");
  await resize();
  expect(view.count()).toBe(3);
  expect(view.toast).not.toHaveBeenCalled();
});

it("shows a row for each picture at once, and Send visibly waits for them", async () => {
  const resize = heldDecoder();
  const view = pictureComposer();
  view.type("Look at these");
  view.pick("one.jpg", "two.jpg", "three.jpg");
  expect(view.rows()).toEqual([
    "one.jpgPreparing…",
    "two.jpgPreparing…",
    "three.jpgPreparing…",
  ]);
  expect(view.send().disabled).toBe(true);
  expect(view.send().title).toBe("Waiting for pictures");
  view.enter();
  expect(view.toast).toHaveBeenCalledExactlyOnceWith({
    variant: "error",
    message: "Not sent yet: pictures are still being prepared.",
  });
  await resize();
  expect(view.rows()).toEqual([]);
  expect(view.send().disabled).toBe(false);
});

it("keeps the picked pictures when the person types while they resize", async () => {
  const resize = heldDecoder();
  const view = pictureComposer();
  view.pick("one.jpg", "two.jpg", "three.jpg");
  view.type("Look at these");
  await resize();
  expect(view.count()).toBe(3);
  expect(view.toast).not.toHaveBeenCalled();
});

it("keeps the other pictures when one cannot be read, and names it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const resize = heldDecoder();
  let decodes = 0;
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      naturalWidth = 400;
      naturalHeight = 300;
      decode = () => {
        decodes += 1;
        return decodes === 2
          ? Promise.reject(new Error("invalid image"))
          : Promise.resolve();
      };
    },
  );
  const view = pictureComposer();
  view.pick("one.jpg", "bad.jpg", "three.jpg");
  await resize();
  expect(view.count()).toBe(2);
  expect(view.toast).toHaveBeenCalledExactlyOnceWith({
    variant: "error",
    message:
      "bad.jpg was not attached. The browser could not decode the attached image.",
  });
});

it.each(["paste", "drop"] as const)(
  "attaches a picture on %s through the Attach key's checks, and leaves text alone",
  async (kind) => {
    const logged = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const toast = vi.fn(() => true);
    const slash = toastingSlash(toast);
    vi.stubGlobal(
      "Image",
      class {
        src = "";
        decode = vi.fn().mockRejectedValue(new Error("invalid image"));
      },
    );
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn().mockReturnValue("blob:prompt-image"),
      revokeObjectURL: vi.fn(),
    });
    const container = document.createElement("div");
    const root = createRoot(container);
    roots.add(root);
    act(() => {
      root.render(
        <ChatComposer
          queuedRecall={undefined}
          draft="Look"
          onAbort={vi.fn()}
          onChange={vi.fn()}
          onSend={vi.fn()}
          onImagesChange={vi.fn()}
          status="idle"
          viewState={{ kind: "idle" }}
          textareaRef={createRef<HTMLTextAreaElement>()}
          slash={slash}
        />,
      );
    });
    const field = container.querySelector("textarea");
    if (field === null) throw new Error("Missing message field");
    const send = async (files: File[]) => {
      const event = new Event(kind, { bubbles: true, cancelable: true });
      Object.defineProperty(
        event,
        kind === "paste" ? "clipboardData" : "dataTransfer",
        {
          value: {
            files,
            types: files.length > 0 ? ["Files"] : ["text/plain"],
          },
        },
      );
      await act(async () => {
        field.dispatchEvent(event);
        await Promise.resolve();
      });
      return event.defaultPrevented;
    };
    expect(await send([])).toBe(false);
    expect(await send([new File(["a"], "a.txt", { type: "text/plain" })])).toBe(
      false,
    );
    expect(toast).not.toHaveBeenCalled();
    // A picture the browser cannot read is refused by the one existing check.
    expect(await send([new File(["x"], "x.jpg", { type: "image/jpeg" })])).toBe(
      true,
    );
    await vi.waitFor(() => {
      expect(toast).toHaveBeenCalledTimes(1);
    });
    expect(logged.mock.calls[0]?.[0]).toContain("fit prompt images");
  },
);

function renderBusy(
  viewState: import("../src/conversation.js").ParakeetSessionViewState,
  work: readonly import("../src/headless.js").ParakeetWork[] = [],
) {
  const store = createParakeetInteractions();
  store.showWork(work);
  const slash: SlashCommandController = {
    completion: { kind: "none" },
    open: false,
    selected: 0,
    hints: [],
    interactions: store.snapshot(),
    store,
    awaiting: { items: [], position: 0, total: 0 },
    move: () => false,
    highlight: () => undefined,
    complete: () => false,
    dismiss: () => false,
    submit: () => undefined,
    submitNow: () => undefined,
    choose: () => undefined,
    available: () => false,
    registered: () => false,
    runCommand: () => undefined,
  };
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="idle"
        viewState={viewState}
        textareaRef={createRef<HTMLTextAreaElement>()}
        slash={slash}
      />,
    );
  });
  return {
    cards: () => [...container.querySelectorAll('[data-kind="work"]')],
    text: () => container.textContent,
    busy: () => container.querySelector(".parakeet-composer-busy"),
    slot: () => container.querySelector(".parakeet-composer-busy-slot"),
    said: () =>
      container.querySelector("[data-busy-announcement]")?.textContent,
  };
}

/** A sign shows once its state has lasted long enough not to flash. */
function waitForDot() {
  act(() => {
    vi.advanceTimersByTime(400);
  });
}

it("renders nothing of the busy sign when nothing runs", () => {
  const idle = renderBusy({ kind: "idle" });
  expect(idle.slot()).not.toBeNull();
  expect(idle.busy()).toBeNull();
  expect(idle.said()).toBe("");
});

it("keeps the dot's place, and shows no dot for a turn too short to see", () => {
  vi.useFakeTimers();
  const turn = renderBusy({ kind: "thinking" });
  expect(turn.slot()).not.toBeNull();
  act(() => {
    vi.advanceTimersByTime(399);
  });
  expect(turn.busy()).toBeNull();
  vi.useRealTimers();
});

it("shows a running turn as a dot with words only for screen readers", () => {
  vi.useFakeTimers();
  const turn = renderBusy({ kind: "thinking" });
  waitForDot();
  vi.useRealTimers();
  expect(turn.busy()?.textContent).toBe("");
  expect(turn.busy()?.closest(".parakeet-composer-trailing")).not.toBeNull();
  expect(turn.said()).toBe("Agent is busy");
});

const approved = (key: string, since = 0) => ({
  key,
  name: `Prints: make picture ${key}`,
  since,
});

it("draws approved work as a card with its time, and only a dot below", () => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  const active = renderBusy({ kind: "idle" }, [approved("one", 88_000)]);
  const [card] = active.cards();
  expect(card?.textContent).toBe("Prints: make picture one12s");
  expect(card?.querySelector("button")).toBeNull();
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(active.busy()?.textContent).toBe("");
  expect(card?.textContent).toBe("Prints: make picture one13s");
  expect(active.said()).toBe("Approved work running: Prints: make picture one");
  vi.useRealTimers();
});

it("reads minutes once work has run past a minute", () => {
  vi.useFakeTimers();
  vi.setSystemTime(2_000_000);
  const active = renderBusy({ kind: "idle" }, [
    approved("one", 2_000_000 - 59_000),
    approved("two", 2_000_000 - 65_000),
    approved("three", 2_000_000 - 1_500_000),
  ]);
  expect(
    active.cards().map((card) => card.textContent.split("picture ")[1]),
  ).toEqual(["one59s", "two1m 05s", "three25m 00s"]);
  vi.useRealTimers();
});

it("stacks three cards of work and counts the rest", () => {
  const active = renderBusy(
    { kind: "idle" },
    ["1", "2", "3", "4", "5"].map((key) => approved(key)),
  );
  expect(active.cards()).toHaveLength(3);
  expect(active.text()).toContain("+2 more");
});

it("keeps the cause of failed work on its card, with no time or busy dot", () => {
  const failed = renderBusy({ kind: "idle" }, [
    {
      ...approved("one"),
      ended: { tone: "error", words: "Did not run. Prints said: no credit" },
    },
  ]);
  expect(failed.cards()[0]?.textContent).toBe(
    "Prints: make picture oneDid not run. Prints said: no credit",
  );
  expect(failed.busy()).toBeNull();
  expect(failed.said()).toBe(
    "Prints: make picture one: Did not run. Prints said: no credit",
  );
});

it("keeps the busy dot beside Send where there is no footer", () => {
  vi.useFakeTimers();
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="streaming"
        viewState={{ kind: "responding" }}
        showFooter={false}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  waitForDot();
  vi.useRealTimers();
  expect(
    container.querySelector(
      ".caps-composer-bar > .parakeet-composer-busy-slot > .parakeet-composer-busy",
    ),
  ).not.toBeNull();
});

it("sends a picture the Agent reads through the draft, and any other file to the Computer", async () => {
  const onImagesChange = vi.fn();
  const onAttach = vi.fn();
  const container = document.createElement("div");
  const root = createRoot(container);
  roots.add(root);
  document.body.append(container);
  act(() => {
    root.render(
      <ChatComposer
        queuedRecall={undefined}
        onImagesChange={onImagesChange}
        attachments={{ files: [], onAttach, onRemove: vi.fn() }}
        draft=""
        onAbort={vi.fn()}
        onChange={vi.fn()}
        onSend={vi.fn()}
        status="idle"
        viewState={{ kind: "idle" }}
        textareaRef={createRef<HTMLTextAreaElement>()}
      />,
    );
  });
  // Small enough to ride as it is, so no decoder is needed here.
  const picture = new File(["webp"], "shot.webp", { type: "image/webp" });
  const heic = new File(["heic"], "photo.heic", { type: "image/heic" });
  const input = container.querySelector('input[type="file"]');
  Object.defineProperty(input, "files", { value: [picture, heic] });
  await act(async () => {
    input?.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(onAttach).toHaveBeenCalledWith([heic]);
  expect(onImagesChange).toHaveBeenCalledWith([
    expect.objectContaining({ type: "image", mimeType: "image/webp" }),
  ]);
});
