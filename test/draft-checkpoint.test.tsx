// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import * as Redacted from "effect/Redacted";
import {
  ParakeetProvider,
  createParakeetInteractions,
  useComposer,
  useRestoreUnsentPrompts,
  useStatus,
  type ComposerController,
  type UnsentPrompt,
  type ParakeetDraftStorage,
  type ParakeetDraftIdentity,
} from "../src/headless.js";
import type { ParakeetSession } from "../src/session.js";
import type { SessionFrame } from "@fungi.computer/session-wire";
import {
  ShiitakeError,
  createSessionClient,
  type WithdrawResult,
} from "@fungi.computer/session-wire";
import {
  commandHandler,
  noExtension,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

const roots = new Set<Root>();
Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});
afterEach(() => {
  act(() => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  localStorage.clear();
});

/** What the browser client reports when a request never reaches the service. */
const lostRequest = () =>
  new ShiitakeError(
    "runtime",
    "unavailable",
    "Request failed: Failed to fetch",
    undefined,
    new TypeError("Failed to fetch"),
  );

function mount(
  storage?: ParakeetDraftStorage,
  options: Readonly<{
    address?: string;
    draftIdentity?: ParakeetDraftIdentity;
    outcome?: WithdrawResult | Error;
    queryClient?: QueryClient;
    unsent?: readonly UnsentPrompt[];
    /** Requests break on the way, while the feed has not noticed. */
    networkDown?: boolean;
    persistDraftImage?: (
      image: NonNullable<ComposerController["images"]>[number],
    ) => boolean;
  }> = {},
) {
  let current: ComposerController | undefined;
  let live = false;
  let sends = 0;
  const requests: string[] = [];
  const images: unknown[] = [];
  const withdrawals: string[] = [];
  const interactions = createParakeetInteractions();
  const toasts: string[] = [];
  interactions.subscribeToasts(({ message }) => {
    toasts.push(message);
  });
  const session: ParakeetSession = {
    address: options.address ?? "test://checkpoint",
    command: commandHandler((input) => {
      sends += 1;
      requests.push(input.requestId);
      images.push(input.images);
      return options.networkDown === true
        ? Promise.reject(lostRequest())
        : new Promise(() => undefined);
    }),
    latestPending: () => Promise.resolve(null),
    withdraw: (requestId) => {
      withdrawals.push(requestId);
      if (options.networkDown === true) return Promise.reject(lostRequest());
      return options.outcome instanceof Error
        ? Promise.reject(options.outcome)
        : Promise.resolve(options.outcome ?? { status: "unknown" });
    },
    extension: noExtension,
    read: () => Promise.resolve(sessionSnapshot()),
    watch: () =>
      Promise.resolve({
        snapshot: sessionSnapshot(),
        changes: {
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise<IteratorResult<SessionFrame>>(() => undefined),
          }),
        },
        close: () => Promise.resolve(),
      }),
  };
  function Probe() {
    current = useComposer();
    const restoreUnsent = useRestoreUnsentPrompts();
    useEffect(() => {
      if (options.unsent) void restoreUnsent(options.unsent);
    }, [restoreUnsent]);
    live = useStatus().observation.status === "live";
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <QueryClientProvider client={options.queryClient ?? new QueryClient()}>
        <ParakeetProvider
          session={session}
          draftStorage={storage}
          interactionStore={interactions}
          draftIdentity={options.draftIdentity}
          persistDraftImage={options.persistDraftImage}
        >
          <Probe />
        </ParakeetProvider>
      </QueryClientProvider>,
    );
  });
  return {
    async ready() {
      await vi.waitFor(async () => {
        await act(async () => {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 0);
          });
        });
        expect(live).toBe(true);
      });
    },
    composer() {
      if (current === undefined) throw new Error("Composer unavailable");
      return current;
    },
    sends: () => sends,
    images: () => images,
    toasts,
    interactions,
    requests,
    withdrawals,
    close() {
      act(() => {
        root.unmount();
      });
      roots.delete(root);
    },
  };
}

it("keeps excluded pictures only in memory and restores an omission notice in another composer", async () => {
  const image = {
    type: "image",
    data: "private-picture-bytes",
    mimeType: "image/png",
  } as const;
  const first = mount(undefined, { persistDraftImage: () => false });
  await first.ready();
  act(() => {
    first.composer().setImages([image]);
  });
  expect(first.composer().images).toEqual([image]);
  const serialized = localStorage.getItem(
    "fungi.parakeet.drafts.v2:test://checkpoint",
  );
  expect(serialized).not.toContain(image.data);
  expect(serialized).toContain('"omittedImages":1');
  const second = mount(undefined, { persistDraftImage: () => false });
  await second.ready();
  expect(second.composer().images).toBeUndefined();
  expect(second.composer().omittedImages).toBe(1);
  act(() => {
    second.composer().send();
  });
  expect(first.sends()).toBe(0);
  expect(second.sends()).toBe(0);
  second.close();
  first.close();
  const reopened = mount(undefined, { persistDraftImage: () => false });
  await reopened.ready();
  expect(reopened.composer().images).toBeUndefined();
  act(() => {
    reopened.composer().send();
  });
  expect(reopened.sends()).toBe(0);
});

it("drops disposable journals from the superseded storage key", async () => {
  const remove = vi.spyOn(Storage.prototype, "removeItem");
  localStorage.setItem(
    "fungi.parakeet.drafts.v1:test://checkpoint",
    JSON.stringify({ draft: "Disposable old draft", pending: [] }),
  );
  const view = mount();
  await view.ready();
  expect(view.composer().draft).toBe("");
  expect(
    localStorage.getItem("fungi.parakeet.drafts.v1:test://checkpoint"),
  ).toBeNull();
  act(() => {
    view.composer().setDraft("Current draft");
  });
  expect(
    localStorage.getItem("fungi.parakeet.drafts.v2:test://checkpoint"),
  ).toContain("Current draft");
  expect(remove.mock.calls).toEqual([
    ["fungi.parakeet.drafts.v1:test://checkpoint"],
  ]);
});

it.each([
  "{invalid JSON",
  JSON.stringify({ draft: "Invalid journal shape", pending: "not an array" }),
])(
  "keeps the conversation usable with a malformed saved journal: %s",
  async (saved) => {
    const diagnostic = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const key = "fungi.parakeet.drafts.v2:test://checkpoint";
    localStorage.setItem(key, saved);
    const view = mount();
    await view.ready();
    expect(view.composer().draft).toBe("");
    expect(view.sends()).toBe(0);
    expect(diagnostic).toHaveBeenCalledWith(
      expect.stringContaining('"operation":"read saved draft"'),
      expect.anything(),
    );
    act(() => {
      view.composer().setDraft("A fresh usable draft");
    });
    expect(localStorage.getItem(key)).toContain("A fresh usable draft");
  },
);

it("keeps the conversation usable when reading its draft storage throws", async () => {
  const diagnostic = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const storage: ParakeetDraftStorage = {
    getItem() {
      throw new DOMException("Storage denied for this origin", "SecurityError");
    },
    removeItem(key) {
      localStorage.removeItem(key);
    },
    setItem(key, value) {
      localStorage.setItem(key, value);
    },
  };
  const view = mount(storage);
  await view.ready();
  expect(view.composer().draft).toBe("");
  expect(view.sends()).toBe(0);
  expect(diagnostic).toHaveBeenCalledWith(
    expect.stringContaining('"operation":"read saved draft"'),
    expect.anything(),
  );
  act(() => {
    view.composer().setDraft("A fresh usable draft");
  });
  expect(
    localStorage.getItem("fungi.parakeet.drafts.v2:test://checkpoint"),
  ).toContain("A fresh usable draft");
});

it("keeps sandboxed drafts in memory and reports unavailable storage without a user notice", async () => {
  const cause = new DOMException(
    "Storage denied for this origin",
    "SecurityError",
  );
  const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
    throw cause;
  });
  const first = mount();
  await first.ready();
  expect(first.interactions.snapshot().notice).toBeUndefined();
  expect(JSON.parse(String(report.mock.calls[0]?.[0]))).toMatchObject({
    event: "parakeet_operation_failed",
    operation: "acquire draft storage",
  });
  const retained: unknown = report.mock.calls[0]?.[1];
  expect(Redacted.isRedacted(retained)).toBe(true);
  if (!Redacted.isRedacted(retained))
    throw new Error("Missing draft storage cause");
  expect(Redacted.value(retained)).toBe(cause);
  act(() => {
    first.composer().setDraft("A session-only draft");
  });
  expect(first.composer().draft).toBe("A session-only draft");
  expect(first.composer().checkpointDraft()).toEqual({
    status: "failed",
    reason: "Durable draft storage is unavailable",
  });
  await act(async () => {
    first.composer().send();
    await Promise.resolve();
  });
  expect(first.sends()).toBe(1);
  act(() => {
    first.composer().setDraft("An unsent draft that cannot survive closing");
  });
  expect(first.composer().draft).toBe(
    "An unsent draft that cannot survive closing",
  );
  first.close();
  expect(mount().composer().draft).toBe("");
});

it("reports obsolete-journal cleanup failure without dropping a current draft", async () => {
  const diagnostic = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const key = "fungi.parakeet.drafts.v2:test://checkpoint";
  localStorage.setItem(
    key,
    JSON.stringify({ draft: "Keep the current draft", pending: [] }),
  );
  const storage: ParakeetDraftStorage = {
    getItem: (name) => localStorage.getItem(name),
    setItem: (name, value) => {
      localStorage.setItem(name, value);
    },
    removeItem() {
      throw new DOMException("Storage is read-only", "SecurityError");
    },
  };
  const view = mount(storage);
  await view.ready();
  expect(view.composer().draft).toBe("Keep the current draft");
  expect(view.sends()).toBe(0);
  expect(diagnostic).toHaveBeenCalledWith(
    expect.stringContaining('"operation":"discard obsolete draft journal"'),
    expect.anything(),
  );
  act(() => {
    view.composer().setDraft("A fresh current draft");
  });
  expect(localStorage.getItem(key)).toContain("A fresh current draft");
});

it("uses a supplied durable adapter without reading the sandboxed browser storage getter", () => {
  const storage = localStorage;
  const getter = vi
    .spyOn(globalThis, "localStorage", "get")
    .mockImplementation(() => {
      throw new DOMException("Storage denied for this origin", "SecurityError");
    });
  const first = mount(storage);
  act(() => {
    first.composer().setDraft("A durable adapter draft");
  });
  expect(first.composer().checkpointDraft()).toEqual({ status: "saved" });
  expect(first.interactions.snapshot().notice).toBeUndefined();
  first.close();
  expect(mount(storage).composer().draft).toBe("A durable adapter draft");
  expect(getter).not.toHaveBeenCalled();
});

it("checkpoints the latest revision through an older callback and restores newer typing without sending", () => {
  const first = mount();
  const captureAtRestart = first.composer().checkpointDraft;
  act(() => {
    first.composer().setDraft("Earlier text");
  });
  const captured = "  Latest text\nwith exact whitespace  ";
  act(() => {
    first.composer().setDraft(captured);
  });
  expect(captureAtRestart()).toEqual({ status: "saved" });
  expect(first.composer().draft).toBe(captured);
  const newer = `${captured}\nand still newer typing`;
  act(() => {
    first.composer().setDraft(newer);
  });
  first.close();
  const resumed = mount();
  expect(resumed.composer().draft).toBe(newer);
  expect(captureAtRestart()).toEqual({
    status: "failed",
    reason: "Conversation is no longer mounted",
  });
  expect(resumed.composer().draft).toBe(newer);
  expect(resumed.sends()).toBe(0);
});

const identity: ParakeetDraftIdentity = {
  agentId: "durable-agent",
  sessionId: "durable-session",
};
// The same public producer as Local: version replacement changes both port and
// serviceId, but neither belongs to the durable owner pair.
const oldAddress = createSessionClient({
  baseUrl: "http://127.0.0.1:40123/service/old/agents/durable-agent",
}).session(identity.sessionId).address;
const replacementAddress = createSessionClient({
  baseUrl: "http://127.0.0.1:40124/service/replacement/agents/durable-agent",
}).session(identity.sessionId).address;

it.each([false, true])(
  "does not resurrect a consumed command on remount (consume on dispatch: %s)",
  async (consumeOnDispatch) => {
    const first = mount(localStorage, {
      address: oldAddress,
      draftIdentity: identity,
    });
    act(() => {
      first.composer().setDraft("/test consumed");
    });
    await act(async () => {
      await first.composer().submitCommand((_draft, consume) => {
        if (consumeOnDispatch) consume();
        return Promise.resolve({ status: "handled" });
      });
    });
    expect(first.composer().draft).toBe("");
    first.close();
    const resumed = mount(localStorage, {
      address: replacementAddress,
      draftIdentity: identity,
    });
    expect(resumed.composer().draft).toBe("");
    expect(resumed.sends()).toBe(0);
  },
);

it.each(["Newer typing", "/test original"])(
  "never clears a newer draft revision when the old command finishes: %s",
  async (newer) => {
    const first = mount();
    act(() => {
      first.composer().setDraft("/test original");
    });
    let complete: (() => void) | undefined;
    const running = first.composer().submitCommand(
      () =>
        new Promise((resolve) => {
          complete = () => {
            resolve({ status: "handled" });
          };
        }),
    );
    act(() => {
      first.composer().setDraft("Intermediate newer revision");
      first.composer().setDraft(newer);
    });
    if (complete === undefined) throw new Error("Command was not dispatched");
    const finish = complete;
    await act(async () => {
      finish();
      await running;
    });
    expect(first.composer().draft).toBe(newer);
    first.close();
    expect(mount().composer().draft).toBe(newer);
  },
);

it("refuses command consumption if the existing journal cannot commit, preserving the live and durable draft", async () => {
  let refuseWrites = false;
  const storage: ParakeetDraftStorage = {
    getItem: (key) => localStorage.getItem(key),
    removeItem(key) {
      localStorage.removeItem(key);
    },
    setItem: (key, value) => {
      if (refuseWrites) throw new Error("Disk is full");
      localStorage.setItem(key, value);
    },
  };
  const first = mount(storage);
  act(() => {
    first.composer().setDraft("/test keep");
  });
  refuseWrites = true;
  let dispatched = false;
  await act(async () => {
    await expect(
      first.composer().submitCommand((_draft, consume) => {
        consume();
        dispatched = true;
        return Promise.resolve({ status: "handled" });
      }),
    ).rejects.toThrow("Disk is full");
  });
  expect(dispatched).toBe(false);
  expect(first.composer().draft).toBe("/test keep");
  first.close();
  refuseWrites = false;
  expect(mount(storage).composer().draft).toBe("/test keep");
});

it.each([false, true])(
  "preserves the declared consume decision when a command fails (consumed: %s)",
  async (consumed) => {
    const first = mount();
    act(() => {
      first.composer().setDraft("/test fails");
    });
    await act(async () => {
      await first.composer().submitCommand((_draft, consume) => {
        if (consumed) consume();
        return Promise.resolve({
          status: "failed",
          error: { code: "handler_failed", message: "Command failed" },
        });
      });
    });
    const expected = consumed ? "" : "/test fails";
    expect(first.composer().draft).toBe(expected);
    first.close();
    expect(mount().composer().draft).toBe(expected);
  },
);

it("restores the owner-scoped draft across changed service addresses and isolates other Sessions and Agents", () => {
  expect(replacementAddress).not.toBe(oldAddress);
  const first = mount(localStorage, {
    address: oldAddress,
    draftIdentity: identity,
  });
  const text = "  Exact draft\nacross service replacement  ";
  act(() => {
    first.composer().setDraft(text);
  });
  expect(first.composer().checkpointDraft()).toEqual({ status: "saved" });
  first.close();
  const resumed = mount(localStorage, {
    address: replacementAddress,
    draftIdentity: identity,
  });
  expect(resumed.composer().draft).toBe(text);
  expect(resumed.sends()).toBe(0);
  for (const other of [
    { ...identity, sessionId: "different-session" },
    { ...identity, agentId: "different-agent" },
  ]) {
    const isolated = mount(localStorage, {
      address: createSessionClient({
        baseUrl: `http://127.0.0.1:40124/service/replacement/agents/${other.agentId}`,
      }).session(other.sessionId).address,
      draftIdentity: other,
    });
    expect(isolated.composer().draft).toBe("");
    expect(isolated.sends()).toBe(0);
    isolated.close();
  }
  expect(resumed.composer().draft).toBe(text);
  expect(localStorage.length).toBe(1);
});

it("says in plain words that a message sent into an outage is kept", async () => {
  const diagnostic = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  const first = mount(localStorage, { draftIdentity: identity });
  await first.ready();
  act(() => {
    first.composer().setDraft("Sent as the server went away");
  });
  act(() => {
    first.composer().send();
  });
  expect(first.composer().checkpointDraft()).toEqual({ status: "saved" });
  first.close();
  const resumed = mount(localStorage, {
    draftIdentity: identity,
    outcome: new Error("Request withdrawal request failed: Failed to fetch"),
  });
  const toasts: string[] = [];
  resumed.interactions.subscribeToasts(({ message }) => {
    toasts.push(message);
  });
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    expect(toasts).toEqual([
      "Couldn’t check whether your message arrived. It is kept here and checked again when the connection is back.",
    ]);
  });
  expect(diagnostic).toHaveBeenCalledWith(
    expect.stringContaining('"operation":"confirm a sent prompt"'),
    expect.anything(),
  );
});

const outcomes: WithdrawResult[] = [
  { status: "accepted", commandId: "already-admitted" },
  { status: "unknown" },
];
it.each(outcomes)(
  "reconciles $status pending identity through the replacement transport without resending",
  async (outcome) => {
    const first = mount(localStorage, {
      address: oldAddress,
      draftIdentity: identity,
    });
    await first.ready();
    const submitted = "  Pending first line\nand exact second line  ";
    act(() => {
      first.composer().setDraft(submitted);
    });
    act(() => {
      first.composer().send();
    });
    act(() => {
      first.composer().setDraft("Newer unsent text");
    });
    expect(first.composer().checkpointDraft()).toEqual({ status: "saved" });
    first.close();
    const resumed = mount(localStorage, {
      address: replacementAddress,
      draftIdentity: identity,
      outcome,
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(resumed.withdrawals).toEqual(first.requests);
      expect(resumed.composer().draft).toBe(
        outcome.status === "accepted"
          ? "Newer unsent text"
          : `Newer unsent text\n\n${submitted}`,
      );
    });
    expect(resumed.withdrawals).toEqual(first.requests);
    expect(resumed.withdrawals).toHaveLength(1);
    expect(resumed.sends()).toBe(0);
    expect(resumed.composer().draft).toBe(
      outcome.status === "accepted"
        ? "Newer unsent text"
        : `Newer unsent text\n\n${submitted}`,
    );
    expect(localStorage.length).toBe(1);
  },
);

it("failed checkpoint leaves the live draft and existing durable journal untouched", () => {
  let refuseWrites = false;
  const storage: ParakeetDraftStorage = {
    getItem: (key) => localStorage.getItem(key),
    removeItem(key) {
      localStorage.removeItem(key);
    },
    setItem: (key, value) => {
      if (refuseWrites) throw new Error("Disk is full");
      localStorage.setItem(key, value);
    },
  };
  const view = mount(storage);
  const original = "  Keep this draft\nexactly  ";
  act(() => {
    view.composer().setDraft(original);
  });
  const before = localStorage.getItem(
    "fungi.parakeet.drafts.v2:test://checkpoint",
  );
  refuseWrites = true;
  expect(view.composer().checkpointDraft()).toEqual({
    status: "failed",
    reason: "Disk is full",
  });
  expect(view.composer().draft).toBe(original);
  expect(
    localStorage.getItem("fungi.parakeet.drafts.v2:test://checkpoint"),
  ).toBe(before);
  expect(view.sends()).toBe(0);
});

it("checkpoints pending admission identities without resending or restoring them into the draft", async () => {
  const view = mount();
  await view.ready();
  const submitted = "  Pending exact text  ";
  act(() => {
    view.composer().setDraft(submitted);
  });
  act(() => {
    view.composer().send();
  });
  act(() => {
    view.composer().setDraft("Unsubmitted newer text");
  });
  const before = localStorage.getItem(
    "fungi.parakeet.drafts.v2:test://checkpoint",
  );
  expect(view.composer().checkpointDraft()).toEqual({ status: "saved" });
  expect(
    localStorage.getItem("fungi.parakeet.drafts.v2:test://checkpoint"),
  ).toBe(before);
  expect(view.composer().draft).toBe("Unsubmitted newer text");
  expect(view.sends()).toBe(1);
  expect(before).toContain(submitted);
});

it("keeps an unconfirmed message with its images when another chat is shown, in a page without storage", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage denied for this origin", "SecurityError");
  });
  const queryClient = new QueryClient();
  const first = mount(undefined, { queryClient });
  await first.ready();
  act(() => {
    first.composer().setDraft("What is in this picture?");
    first
      .composer()
      .setImages([{ type: "image", data: "aGk=", mimeType: "image/png" }]);
  });
  await act(async () => {
    first.composer().send();
    await Promise.resolve();
  });
  expect(first.sends()).toBe(1);
  first.close();
  const second = mount(undefined, { queryClient });
  await second.ready();
  await vi.waitFor(() => {
    expect(second.requests).toEqual(first.requests);
  });
  expect(second.images()).toEqual([
    [{ type: "image", data: "aGk=", mimeType: "image/png" }],
  ]);
  expect(second.withdrawals).toEqual([]);
});

it("sends a message kept while the network was down once after another chat was shown", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Storage denied for this origin", "SecurityError");
  });
  const queryClient = new QueryClient();
  const offline = mount(undefined, { queryClient, networkDown: true });
  await offline.ready();
  act(() => {
    offline.composer().setDraft("Sent in a tunnel");
    offline
      .composer()
      .setImages([{ type: "image", data: "aGk=", mimeType: "image/png" }]);
  });
  await act(async () => {
    offline.composer().send();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    expect(offline.withdrawals).toEqual(offline.requests);
  });
  expect(offline.sends()).toBe(1);
  expect(offline.composer().draft).toBe("");
  offline.close();

  const online = mount(undefined, { queryClient });
  await online.ready();
  await vi.waitFor(() => {
    expect(online.requests).toEqual(offline.requests);
  });
  expect(online.images()).toEqual([
    [{ type: "image", data: "aGk=", mimeType: "image/png" }],
  ]);
  expect(online.composer().draft).toBe("");
  expect([...offline.toasts, ...online.toasts]).toEqual([]);
});

const picture = {
  requestId: "with-picture",
  text: "What is in this picture?",
  delivery: "followUp",
  images: 1,
} as const;

it("returns a message whose images are gone to the composer and says it was not sent", async () => {
  const view = mount(undefined, { unsent: [picture] });
  await view.ready();
  await vi.waitFor(() => {
    expect(view.composer().draft).toBe(picture.text);
  });
  expect(view.withdrawals).toEqual([picture.requestId]);
  expect(view.sends()).toBe(0);
  expect(view.toasts).toEqual([expect.stringMatching(/^Not sent: /u)]);
});

it("offers nothing again when the message with images had arrived", async () => {
  const view = mount(undefined, {
    unsent: [picture],
    outcome: { status: "accepted", commandId: "done" },
  });
  await view.ready();
  await vi.waitFor(() => {
    expect(view.withdrawals).toEqual([picture.requestId]);
  });
  expect(view.composer().draft).toBe("");
  expect(view.sends()).toBe(0);
});
