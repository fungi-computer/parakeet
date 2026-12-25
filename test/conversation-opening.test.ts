import { createCapabilityRegistry } from "@fungi.computer/agar";
import { ShiitakeError } from "@fungi.computer/session-wire";
import { QueryClient } from "@tanstack/react-query";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";

import {
  createConversationOpeningOwner,
  eventSourceFor,
  type OpenConversation,
  type OpeningServices,
  type PendingSelection,
} from "../src/conversation-opening.js";
import type { ParakeetSession } from "../src/headless.js";
import {
  commandHandler,
  commandResult,
  noExtension,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

describe("shared conversation opening", () => {
  it("streams Grove's and Stage's Session events through the host fetch", async () => {
    const requested: string[] = [];
    const Source = eventSourceFor((input) => {
      requested.push(new Request(input).url);
      return Promise.resolve(
        new Response("data: ok\n\n", {
          headers: { "content-type": "text/event-stream" },
        }),
      );
    });
    const source = new Source("https://host.invalid/events");
    await new Promise<void>((resolve) => {
      source.addEventListener("message", () => {
        resolve();
      });
    });
    source.close();
    expect(requested).toEqual(["https://host.invalid/events"]);
  });
});

function fakeSession(sessionId: string, failRead: boolean): ParakeetSession {
  return {
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    address: sessionId,
    extension: noExtension,
    command: commandHandler(commandResult),
    read: () =>
      failRead
        ? Promise.reject(new Error("the read failed"))
        : Promise.resolve(sessionSnapshot()),
    watch: () => Promise.reject(new Error("no watch in this test")),
  };
}

function setup(
  failing: ReadonlySet<string>,
  reportsSelection = false,
  createClient?: OpeningServices<ParakeetSession>["createClient"],
) {
  const openSession = vi.fn((sessionId: string) =>
    fakeSession(sessionId, failing.has(sessionId)),
  );
  const closeTransport = vi.fn(() => Promise.resolve());
  const services: OpeningServices<ParakeetSession> = {
    openAgent: () =>
      Promise.resolve({
        baseUrl: "https://agent.invalid",
        fetch: () => Promise.reject(new Error("no network in this test")),
        close: closeTransport,
      }),
    createClient:
      createClient ??
      (() => ({
        session: openSession,
        close: () => Promise.resolve(),
      })),
  };
  const events: string[] = [];
  let open: OpenConversation<ParakeetSession> | null = null;
  let error: string | null = null;
  let pending: PendingSelection | null = null;
  const reportAgentSessionSelection = vi.fn(
    (selection: PendingSelection | null) => {
      events.push(`report:${selection?.sessionId ?? "none"}`);
      return Promise.resolve();
    },
  );
  const owner = createConversationOpeningOwner({
    connection: {
      capabilities: createCapabilityRegistry(),
      ui: { reportAgentSessionSelection },
    },
    queryClient: new QueryClient(),
    services,
    reportsSelection,
    onPending: (selection) => {
      pending = selection;
    },
    onConversation: (conversation) => {
      open = conversation;
      events.push(`open:${conversation?.sessionId ?? "none"}`);
    },
    onError: (message) => {
      error = message instanceof Error ? message.message : message;
    },
  });
  return {
    owner,
    events,
    reportAgentSessionSelection,
    openSession,
    closeTransport,
    state: () => ({ open, error, pending }),
  };
}

describe("conversation opening owner", () => {
  it("closes a client that finishes loading after its view closes", async () => {
    let release!: (
      client: Awaited<
        ReturnType<OpeningServices<ParakeetSession>["createClient"]>
      >,
    ) => void;
    const ready = new Promise<
      Awaited<ReturnType<OpeningServices<ParakeetSession>["createClient"]>>
    >((resolve) => {
      release = resolve;
    });
    const createClient = vi.fn(() => ready);
    const client = {
      session: vi.fn((id: string) => fakeSession(id, false)),
      close: vi.fn(() => Promise.resolve()),
    };
    const harness = setup(new Set(), false, createClient);
    harness.owner.select("agent", "session");
    await vi.waitFor(() => {
      expect(createClient).toHaveBeenCalledOnce();
    });
    harness.owner.close();
    release(client);
    await vi.waitFor(() => {
      expect(client.close).toHaveBeenCalledOnce();
    });
    expect(harness.closeTransport).toHaveBeenCalledOnce();
    expect(client.session).not.toHaveBeenCalled();
  });

  it("releases the Agent transport when the client cannot load", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const harness = setup(new Set(), false, () =>
      Promise.reject(new Error("client module unavailable")),
    );
    let finishClose!: () => void;
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    harness.closeTransport.mockReturnValueOnce(closing);
    try {
      harness.owner.select("agent", "session");
      await vi.waitFor(() => {
        expect(harness.state().error).toContain("client module unavailable");
      });
      expect(harness.closeTransport).toHaveBeenCalledOnce();
    } finally {
      finishClose();
      await closing;
      harness.owner.close();
      log.mockRestore();
    }
  });

  it("does not report a replaced opening when its baseline arrives late", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let completeBaseline!: (
      snapshot: ReturnType<typeof sessionSnapshot>,
    ) => void;
    const baseline = new Promise<ReturnType<typeof sessionSnapshot>>(
      (resolve) => {
        completeBaseline = resolve;
      },
    );
    const harness = setup(new Set(), true);
    harness.openSession.mockReturnValueOnce({
      ...fakeSession("replaced", false),
      read: () => baseline,
    });
    try {
      harness.owner.select("agent-1", "replaced");
      await vi.waitFor(() => {
        expect(harness.openSession).toHaveBeenCalledWith("replaced");
      });
      harness.owner.select("agent-1", "current");
      await vi.waitFor(() => {
        expect(harness.state().open?.sessionId).toBe("current");
      });
      completeBaseline(sessionSnapshot());
      await setImmediate();
      expect(log).not.toHaveBeenCalled();
      expect(
        harness.reportAgentSessionSelection,
      ).toHaveBeenCalledExactlyOnceWith({
        agentId: "agent-1",
        sessionId: "current",
      });
    } finally {
      harness.owner.close();
      log.mockRestore();
    }
  });

  it.each(["clear", "close"] as const)(
    "%s cancels a pending read without reporting a failure or leaking its client",
    async (action) => {
      const log = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);
      let completeBaseline!: (
        snapshot: ReturnType<typeof sessionSnapshot>,
      ) => void;
      const baseline = new Promise<ReturnType<typeof sessionSnapshot>>(
        (resolve) => {
          completeBaseline = resolve;
        },
      );
      const read = vi.fn(() => baseline);
      const closeClient = vi.fn(() => Promise.resolve());
      const harness = setup(new Set(), true, () => ({
        session: (id) => ({ ...fakeSession(id, false), read }),
        close: closeClient,
      }));
      try {
        harness.owner.select("agent", "pending");
        await vi.waitFor(() => {
          expect(read).toHaveBeenCalledOnce();
        });
        harness.owner[action]();
        await vi.waitFor(() => {
          expect(closeClient).toHaveBeenCalledOnce();
        });
        expect(harness.closeTransport).toHaveBeenCalledOnce();
        completeBaseline(sessionSnapshot());
        await setImmediate();
        expect(harness.state()).toEqual({
          open: null,
          pending: null,
          error: null,
        });
        expect(
          harness.reportAgentSessionSelection,
        ).toHaveBeenCalledExactlyOnceWith(null);
        expect(log).not.toHaveBeenCalled();
      } finally {
        completeBaseline(sessionSnapshot());
        harness.owner.close();
        log.mockRestore();
      }
    },
  );

  it("still reports a read failure even when its message names cancellation", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const cause = new Error("Conversation opening cancelled");
    const harness = setup(new Set(), true);
    harness.openSession.mockReturnValueOnce({
      ...fakeSession("broken", false),
      read: () => Promise.reject(cause),
    });
    try {
      harness.owner.select("agent", "broken");
      await vi.waitFor(() => {
        expect(harness.state().error).toContain(cause.message);
      });
      expect(log).toHaveBeenCalledExactlyOnceWith(
        "Chat Session opening failed",
        cause,
      );
      expect(harness.state().open).toBeNull();
    } finally {
      harness.owner.close();
      log.mockRestore();
    }
  });

  it.each([true, false])(
    "reports a ready conversation before publishing it only for the primary owner (%s)",
    async (reportsSelection) => {
      const harness = setup(new Set(), reportsSelection);
      try {
        harness.owner.select("agent-1", "created");
        await vi.waitFor(() => {
          expect(harness.state().open?.sessionId).toBe("created");
        });
        if (reportsSelection) {
          expect(
            harness.reportAgentSessionSelection,
          ).toHaveBeenCalledExactlyOnceWith({
            agentId: "agent-1",
            sessionId: "created",
          });
          expect(harness.events).toEqual(["report:created", "open:created"]);
        } else {
          expect(harness.reportAgentSessionSelection).not.toHaveBeenCalled();
          expect(harness.events).toEqual(["open:created"]);
        }
      } finally {
        harness.owner.close();
      }
    },
  );

  it("keeps the previous conversation open, and says so, when the next Session's read fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const harness = setup(new Set(["broken"]));
    harness.owner.select("agent-1", "first");
    await vi.waitFor(() => {
      expect(harness.state().open?.sessionId).toBe("first");
    });

    harness.owner.select("agent-1", "broken");
    await vi.waitFor(() => {
      expect(harness.state().error).toBe(
        "This conversation couldn't be opened: the read failed. The previous conversation remains open.",
      );
    });

    expect(harness.state().open?.sessionId).toBe("first");
    expect(harness.state().pending).toBeNull();
    expect(harness.events).toEqual(["open:first"]);
  });

  it("reports the failure and opens nothing when the first Session's read fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const harness = setup(new Set(["broken"]));
    harness.owner.select("agent-1", "broken");
    await vi.waitFor(() => {
      expect(harness.state().error).toBe(
        "This conversation couldn't be opened: the read failed. Try opening it again.",
      );
    });
    expect(harness.state().open).toBeNull();
  });

  it.each([true, false])(
    "bounds opening retries for unavailable reads with a redaction hint of %s",
    async (redaction) => {
      vi.useFakeTimers();
      const failure = new ShiitakeError(
        "runtime",
        "unavailable",
        "Cannot read yet",
        undefined,
        undefined,
        redaction ? "redaction-unavailable" : undefined,
      );
      const read = vi.fn().mockRejectedValue(failure);
      const harness = setup(new Set(), false, () => ({
        session: (id) => ({ ...fakeSession(id, false), read }),
        close: () => Promise.resolve(),
      }));
      try {
        harness.owner.select("agent", "blocked");
        await vi.advanceTimersByTimeAsync(19_999);
        expect(read).toHaveBeenCalledTimes(redaction ? 9 : 2);
        expect(harness.state().error).toContain("Cannot read yet");
        expect(harness.closeTransport).toHaveBeenCalledOnce();
      } finally {
        harness.owner.close();
        vi.useRealTimers();
      }
    },
  );

  it("fails with its cause when the host never answers, and a retry opens it", async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      let hung = true;
      const errors: (string | null)[] = [];
      let open: OpenConversation<ParakeetSession> | null = null;
      const owner = createConversationOpeningOwner<ParakeetSession>({
        connection: {
          capabilities: createCapabilityRegistry(),
          ui: { reportAgentSessionSelection: () => Promise.resolve() },
        },
        queryClient: new QueryClient(),
        services: {
          openAgent: () =>
            hung
              ? new Promise<never>(() => undefined)
              : Promise.resolve({
                  baseUrl: "https://agent.invalid",
                  fetch: () => Promise.reject(new Error("no network")),
                  close: () => Promise.resolve(),
                }),
          createClient: () => ({
            session: (sessionId) => fakeSession(sessionId, false),
            close: () => Promise.resolve(),
          }),
        },
        onPending: () => undefined,
        onConversation: (conversation) => {
          open = conversation;
        },
        onError: (message) => {
          errors.push(message instanceof Error ? message.message : message);
        },
        openDeadlineMs: 20_000,
      });
      owner.select("agent-1", "slow");
      await vi.advanceTimersByTimeAsync(19_999);
      expect(errors).toEqual([null]);
      await vi.advanceTimersByTimeAsync(1);
      expect(errors.at(-1)).toBe(
        "This conversation couldn't be opened: the conversation did not open within 20 seconds. Try opening it again.",
      );
      expect(open).toBeNull();

      hung = false;
      owner.select("agent-1", "slow");
      await vi.advanceTimersByTimeAsync(0);
      expect(open).toMatchObject({ sessionId: "slow" });
    } finally {
      vi.useRealTimers();
    }
  });
});
