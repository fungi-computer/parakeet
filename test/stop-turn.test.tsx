// @vitest-environment jsdom
import type {
  CancelCommand,
  CancelResult,
  SessionCommand,
  SessionFrame,
  SessionSnapshot,
} from "@fungi.computer/session-wire";
import { createWhistle } from "@fungi.computer/whistle";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { ParakeetProvider, type ParakeetToast } from "../src/headless.js";
import { ParakeetView } from "../src/parakeet.js";
import type { ParakeetPromptResult, ParakeetSession } from "../src/session.js";
import {
  accepted,
  commandHandler,
  commandResult,
  idleFacts,
  noExtension,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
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
});

const STOP = '[aria-label="Stop current turn"]';

/** A frame stream that never ends: the Session stays observed. */
const silence: AsyncIterable<SessionFrame> = {
  [Symbol.asyncIterator]: () => ({
    next: () => new Promise<IteratorResult<SessionFrame>>(() => undefined),
    return: () => Promise.resolve({ done: true, value: undefined }),
  }),
};

function session(
  snapshot: SessionSnapshot,
  commands: SessionCommand[],
  {
    prompt = (input) => commandResult(input),
    cancel = (input) => commandResult(input),
  }: Readonly<{
    prompt?: (
      input: Extract<SessionCommand, { type: "prompt" }>,
    ) => Promise<ParakeetPromptResult>;
    cancel?: (input: CancelCommand) => Promise<CancelResult>;
  }> = {},
): ParakeetSession {
  return {
    address: `test://parakeet/stop/${String(roots.size)}`,
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    command: commandHandler(
      (input) => {
        commands.push(input);
        return prompt(input);
      },
      undefined,
      (input) => {
        commands.push(input);
        return cancel(input);
      },
    ),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    watch: () =>
      Promise.resolve({
        snapshot,
        changes: silence,
        close: () => Promise.resolve(),
      }),
  };
}

function render(selected: ParakeetSession) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  const toasts: ParakeetToast[] = [];
  act(() => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ParakeetProvider
          session={selected}
          onToast={(toast) => {
            toasts.push(toast);
          }}
        >
          <ParakeetView commands={createWhistle()} />
        </ParakeetProvider>
      </QueryClientProvider>,
    );
  });
  return { container, toasts };
}

async function settle(operation?: () => void): Promise<void> {
  await act(async () => {
    operation?.();
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function send(container: HTMLElement, text: string): void {
  const input = container.querySelector("textarea");
  if (!(input instanceof HTMLTextAreaElement))
    throw new Error("Composer textarea is unavailable");
  Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set?.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    }),
  );
}

function stop(container: HTMLElement): void {
  const button = container.querySelector<HTMLButtonElement>(STOP);
  if (button === null) throw new Error("Stop current turn is not offered");
  button.click();
}

/**
 * The Session snapshot arrives through an async read and watch; until then the
 * composer shows "connecting" and offers no Stop. Wait for that observation,
 * not for a fixed number of ticks: a loaded runner needs more than one.
 */
async function observed(container: HTMLElement): Promise<void> {
  await vi.waitFor(
    async () => {
      await settle();
      if (container.querySelector(STOP) === null)
        throw new Error("Stop current turn is not offered");
    },
    { timeout: 10_000 },
  );
}

const cancels = (commands: readonly SessionCommand[]) =>
  commands.filter((command) => command.type === "cancel");

// Staging run 47878574474: Grove sent "Set me up" and the journey pressed Stop
// while the send was still being admitted. Stop was offered but sent nothing,
// so the setup turn ran on for 30 s and more.
it("stops a send that Stop caught before the owner admitted it", async () => {
  const commands: SessionCommand[] = [];
  let admit: ((result: ParakeetPromptResult) => void) | undefined;
  const { container } = render(
    session(sessionSnapshot(), commands, {
      prompt: () =>
        new Promise((resolve) => {
          admit = resolve;
        }),
    }),
  );
  await settle(() => {
    send(container, "Set me up");
  });
  // The send is with the owner, still being admitted, when Stop is pressed.
  await vi.waitFor(
    async () => {
      await settle();
      expect(admit).toBeDefined();
    },
    { timeout: 10_000 },
  );
  await observed(container);
  await settle(() => {
    stop(container);
  });
  expect(cancels(commands)).toEqual([]);

  await settle(() => {
    if (admit === undefined)
      throw new Error("The send never reached the Session");
    admit(accepted("command-setup"));
  });
  expect(cancels(commands)).toEqual([
    { type: "cancel", commandId: "command-setup" },
  ]);
});

it("stops a turn still waiting behind other work", async () => {
  const commands: SessionCommand[] = [];
  const { container } = render(
    session(sessionSnapshot({ status: "queued" }), commands),
  );
  await observed(container);
  await settle(() => {
    stop(container);
  });
  expect(cancels(commands)).toEqual([
    { type: "cancel", commandId: "queued-command" },
  ]);
});

it("says why Stop could not stop the turn", async () => {
  const commands: SessionCommand[] = [];
  const { container, toasts } = render(
    session(sessionSnapshot({ status: "thinking" }), commands, {
      cancel: () => Promise.reject(new Error("Agent is unreachable")),
    }),
  );
  await observed(container);
  await settle(() => {
    stop(container);
  });
  expect(cancels(commands)).toEqual([
    { type: "cancel", commandId: "running-command" },
  ]);
  expect(toasts).toMatchObject([
    {
      variant: "error",
      message: "Couldn't stop the turn: Agent is unreachable",
    },
  ]);
});

it("keeps Stop in a state it does not know, and says when there is nothing to stop", async () => {
  const later = (terminals: readonly { commandId: string }[]) =>
    sessionSnapshot({
      activity: { ...idleFacts, queue: { state: "unknown" } },
      messages: [
        {
          id: "prompt",
          commandId: "newest",
          sequence: 1,
          value: { role: "user", content: "Tidy up", timestamp: 1 },
        },
      ],
      terminals: terminals.map((run) => ({
        ...run,
        outcome: "completed" as const,
        sequence: 2,
      })),
    });
  const press = async (
    snapshot: SessionSnapshot,
    status: "accepted" | "too_late",
  ) => {
    const commands: SessionCommand[] = [];
    const { container, toasts } = render(
      session(snapshot, commands, {
        cancel: ({ commandId }) => Promise.resolve({ status, commandId }),
      }),
    );
    await observed(container);
    await settle(() => {
      stop(container);
    });
    return [cancels(commands).length, ...toasts.map(({ message }) => message)];
  };
  expect(await press(later([]), "accepted")).toEqual([1]);
  expect(await press(later([]), "too_late")).toEqual([
    1,
    "Couldn't stop the turn: it has already ended",
  ]);
  expect(await press(later([{ commandId: "newest" }]), "accepted")).toEqual([
    0,
    "Couldn't stop the turn: this version sees no running turn in this chat",
  ]);
});

it("treats a state it does not know as busy: Esc stops, and a prompt waits its turn", async () => {
  const commands: SessionCommand[] = [];
  const { container } = render(
    session(
      sessionSnapshot({
        activity: { ...idleFacts, queue: { state: "unknown" } },
        messages: [
          {
            id: "prompt",
            commandId: "newest",
            sequence: 1,
            value: { role: "user", content: "Tidy up", timestamp: 1 },
          },
        ],
      }),
      commands,
    ),
  );
  await observed(container);
  await settle(() => {
    container.querySelector("textarea")?.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Escape",
      }),
    );
  });
  expect(cancels(commands)).toEqual([{ type: "cancel", commandId: "newest" }]);
  await settle(() => {
    send(container, "Then the shed");
  });
  await vi.waitFor(async () => {
    await settle();
    expect(commands.find(({ type }) => type === "prompt")).toMatchObject({
      delivery: "followUp",
    });
  });
});

it("says why a stop deferred until admission could not stop the turn", async () => {
  const commands: SessionCommand[] = [];
  let admit: ((result: ParakeetPromptResult) => void) | undefined;
  const { container, toasts } = render(
    session(sessionSnapshot(), commands, {
      prompt: () =>
        new Promise((resolve) => {
          admit = resolve;
        }),
      cancel: () => Promise.resolve({ status: "unknown" }),
    }),
  );
  await settle(() => {
    send(container, "Set me up");
  });
  await vi.waitFor(
    async () => {
      await settle();
      expect(admit).toBeDefined();
    },
    { timeout: 10_000 },
  );
  await observed(container);
  await settle(() => {
    stop(container);
  });
  await settle(() => {
    admit?.(accepted("command-setup"));
  });
  expect(cancels(commands)).toEqual([
    { type: "cancel", commandId: "command-setup" },
  ]);
  expect(toasts).toMatchObject([
    {
      variant: "error",
      message: "Couldn't stop the turn: the Agent has no record of that turn",
    },
  ]);
});
