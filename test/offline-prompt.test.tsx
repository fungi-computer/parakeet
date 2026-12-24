// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  ParakeetProvider,
  useComposer,
  useLastSessionReplyAt,
  useStatus,
  useTimeline,
} from "../src/headless.js";
import type { ParakeetToast } from "../src/headless.js";
import type { ParakeetSession } from "../src/session.js";
import { ShiitakeError, type SessionFrame } from "@fungi.computer/session-wire";
import {
  accepted,
  commandHandler,
  noExtension,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
});

it.each(["unavailable", "connecting"] as const)(
  "holds one dimmed %s prompt and admits it once after a fresh watch snapshot",
  async (outage) => {
    const snapshots = sessionSnapshot();
    let rejectLost: ((cause: Error) => void) | undefined;
    const lost = new Promise<IteratorResult<SessionFrame>>(
      (_resolve, reject) => {
        rejectLost = reject;
      },
    );
    let opens = 0;
    let reopen: (() => void) | undefined;
    const reopened = new Promise<void>((resolve) => {
      reopen = resolve;
    });
    const sent: string[] = [];
    const sentText: string[] = [];
    const session: ParakeetSession = {
      address: "test://offline-prompt",
      extension: noExtension,
      command: commandHandler((input) => {
        sent.push(input.requestId);
        sentText.push(input.text);
        return Promise.resolve(accepted("offline-command"));
      }),
      read: () => Promise.resolve(snapshots),
      latestPending: () => Promise.resolve(null),
      withdraw: () => Promise.resolve({ status: "unknown" }),
      watch: async () => {
        opens += 1;
        if (opens > 1) await reopened;
        const next =
          opens === 1
            ? () => lost
            : () => new Promise<IteratorResult<SessionFrame>>(() => undefined);
        return Promise.resolve({
          snapshot: snapshots,
          changes: {
            [Symbol.asyncIterator]: () => ({
              next,
            }),
          },
          close: () => Promise.resolve(),
        });
      },
    };
    let composer: ReturnType<typeof useComposer> | undefined;
    let status: ReturnType<typeof useStatus> | undefined;
    let lastReplyAt: number | undefined;
    let tail: ReturnType<typeof useTimeline>["tail"] = [];
    function Probe() {
      composer = useComposer();
      status = useStatus();
      lastReplyAt = useLastSessionReplyAt();
      tail = useTimeline().tail;
      return null;
    }
    const root = createRoot(document.createElement("div"));
    const client = new QueryClient();
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <ParakeetProvider session={session}>
              <Probe />
            </ParakeetProvider>
          </QueryClientProvider>,
        );
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        expect(status?.observation.status).toBe("live");
      });
      expect(lastReplyAt).toBeGreaterThan(0);
      const deliveredAt = lastReplyAt;
      if (deliveredAt === undefined)
        throw new Error("Watch did not deliver its snapshot");
      if (rejectLost === undefined) throw new Error("Watch did not register");
      const loseWatch = rejectLost;
      await act(async () => {
        loseWatch(new Error("watch lost"));
        await Promise.resolve();
      });
      await vi.waitFor(() => {
        expect(status?.observation.status).toBe("unavailable");
      });
      expect(lastReplyAt).toBe(deliveredAt);
      let reconnecting: Promise<unknown> | undefined;
      if (outage === "connecting") {
        act(() => {
          reconnecting = status?.reconnect();
        });
        await vi.waitFor(() => {
          expect(status?.observation.status).toBe("connecting");
        });
      }
      await act(async () => {
        composer?.setDraft("Keep this one");
        composer?.send();
        await Promise.resolve();
      });
      expect(sent).toEqual([]);
      expect(tail).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "user_message",
            text: "Keep this one",
            status: "queued",
          }),
        ]),
      );
      expect(composer?.draft).toBe("");
      act(() => {
        composer?.setDraft("Keep editing");
        composer?.send();
      });
      // A second message queues behind the first, in order.
      expect(sent).toEqual([]);
      expect(composer?.draft).toBe("");
      expect(composer?.admissionError).toBeUndefined();
      await act(async () => {
        reopen?.();
        await (reconnecting ?? status?.reconnect());
      });
      await vi.waitFor(() => {
        expect(sent).toHaveLength(2);
      });
      expect(sentText).toEqual(["Keep this one", "Keep editing"]);
      expect(lastReplyAt).toBeGreaterThanOrEqual(deliveredAt);
      expect(opens).toBe(2);
      expect(composer?.admissionError).toBeUndefined();
    } finally {
      act(() => {
        root.unmount();
      });
      client.clear();
      localStorage.clear();
    }
  },
);

it("reopens a dropped watch by itself and sends the queued prompt exactly once", async () => {
  const snapshots = sessionSnapshot();
  let dropFirst: ((cause: Error) => void) | undefined;
  const first = new Promise<IteratorResult<SessionFrame>>(
    (_resolve, reject) => {
      dropFirst = reject;
    },
  );
  let opens = 0;
  let restore: (() => void) | undefined;
  const restored = new Promise<void>((resolve) => {
    restore = resolve;
  });
  const sent: string[] = [];
  const session: ParakeetSession = {
    address: "test://auto-reconnect",
    extension: noExtension,
    command: commandHandler((input) => {
      sent.push(input.text);
      return Promise.resolve(accepted("auto-command"));
    }),
    read: () => Promise.resolve(snapshots),
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    watch: async () => {
      opens += 1;
      // The service stays out through the first retries, then comes back.
      if (opens > 1) await restored;
      const next =
        opens === 1
          ? () => first
          : () => new Promise<IteratorResult<SessionFrame>>(() => undefined);
      return Promise.resolve({
        snapshot: snapshots,
        changes: { [Symbol.asyncIterator]: () => ({ next }) },
        close: () => Promise.resolve(),
      });
    },
  };
  let composer: ReturnType<typeof useComposer> | undefined;
  let status: ReturnType<typeof useStatus> | undefined;
  function Probe() {
    composer = useComposer();
    status = useStatus();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <ParakeetProvider session={session}>
            <Probe />
          </ParakeetProvider>
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(status?.observation.status).toBe("live");
    });
    await act(async () => {
      dropFirst?.(new Error("watch lost"));
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(status?.observation.status).toBe("unavailable");
    });
    await act(async () => {
      composer?.setDraft("Sent while the service was out");
      composer?.send();
      await Promise.resolve();
    });
    expect(sent).toEqual([]);
    // No click: the service returns and the feed reopens on its own.
    await act(async () => {
      restore?.();
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(status?.observation.status).toBe("live");
        expect(sent).toEqual(["Sent while the service was out"]);
      },
      { timeout: 8_000 },
    );
    expect(opens).toBeGreaterThanOrEqual(2);
  } finally {
    act(() => {
      root.unmount();
    });
    client.clear();
    localStorage.clear();
  }
});

/** A Session whose every watch can be dropped by the test, and whose prompts can be held. */
function droppable(address: string) {
  const snapshots = sessionSnapshot();
  const drops: ((cause: Error) => void)[] = [];
  const received: string[] = [];
  const held = new Map<string, () => void>();
  const holding = new Set<string>();
  const withdrawn: string[] = [];
  let blocked = false;
  let unblock: (() => void) | undefined;
  let opens = 0;
  const session: ParakeetSession = {
    address,
    extension: noExtension,
    command: commandHandler((input) => {
      if (holding.has(input.text))
        return new Promise((resolve) => {
          held.set(input.text, () => {
            received.push(input.text);
            resolve(accepted(`command-${input.text}`));
          });
        });
      received.push(input.text);
      return Promise.resolve(accepted(`command-${input.text}`));
    }),
    read: () => Promise.resolve(snapshots),
    latestPending: () => Promise.resolve(null),
    withdraw: (requestId) => {
      withdrawn.push(requestId);
      return Promise.resolve({ status: "unknown" });
    },
    watch: async () => {
      opens += 1;
      if (blocked)
        await new Promise<void>((resolve) => {
          unblock = resolve;
        });
      const dropped = new Promise<IteratorResult<SessionFrame>>(
        (_resolve, reject) => {
          drops.push(reject);
        },
      );
      return {
        snapshot: snapshots,
        changes: {
          [Symbol.asyncIterator]: () => ({ next: () => dropped }),
        },
        close: () => Promise.resolve(),
      };
    },
  };
  return {
    session,
    received,
    withdrawn,
    opens: () => opens,
    drop: (cause = "watch lost") => drops.at(-1)?.(new Error(cause)),
    block: () => {
      blocked = true;
    },
    unblock: () => {
      blocked = false;
      unblock?.();
    },
    hold: (text: string) => holding.add(text),
    release: (text: string) => held.get(text)?.(),
  };
}

function mountProbe(
  session: ParakeetSession,
  onToast?: (toast: ParakeetToast) => void,
) {
  let composer: ReturnType<typeof useComposer> | undefined;
  let status: ReturnType<typeof useStatus> | undefined;
  const probe = {
    get composer() {
      return composer;
    },
    get status() {
      return status;
    },
  };
  function Probe() {
    composer = useComposer();
    status = useStatus();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const client = new QueryClient();
  return {
    probe,
    render: () =>
      act(async () => {
        root.render(
          <QueryClientProvider client={client}>
            <ParakeetProvider session={session} onToast={onToast}>
              <Probe />
            </ParakeetProvider>
          </QueryClientProvider>,
        );
        await Promise.resolve();
      }),
    send: (text: string) =>
      act(async () => {
        probe.composer?.setDraft(text);
        probe.composer?.send();
        await Promise.resolve();
      }),
    close: () => {
      act(() => {
        root.unmount();
      });
      client.clear();
      localStorage.clear();
    },
  };
}

it("keeps the owner's order when the watch drops while the first queued prompt is in flight", async () => {
  const fake = droppable("test://mid-flush-drop");
  const view = mountProbe(fake.session);
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    fake.block();
    await act(async () => {
      fake.drop();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("unavailable");
    });
    for (const text of ["A", "B", "C"]) await view.send(text);
    fake.hold("A");
    // The feed returns; A leaves first and is held in flight.
    await act(async () => {
      fake.unblock();
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(view.probe.status?.observation.status).toBe("live");
      },
      { timeout: 8_000 },
    );
    // The watch drops again with A unconfirmed, then comes back.
    fake.block();
    await act(async () => {
      fake.drop();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("unavailable");
    });
    await act(async () => {
      fake.unblock();
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(view.probe.status?.observation.status).toBe("live");
      },
      { timeout: 8_000 },
    );
    await act(async () => {
      fake.release("A");
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(fake.received).toEqual(["A", "B", "C"]);
      },
      { timeout: 8_000 },
    );
    // A never went back to the draft, and nothing was withdrawn.
    expect(fake.withdrawn).toEqual([]);
    expect(view.probe.composer?.draft).toBe("");
  } finally {
    view.close();
  }
});

it("queues a message typed after the feed returns behind the older queued ones", async () => {
  const fake = droppable("test://live-send-behind-queue");
  const view = mountProbe(fake.session);
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    fake.block();
    await act(async () => {
      fake.drop();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("unavailable");
    });
    fake.hold("A");
    await view.send("A");
    await act(async () => {
      fake.unblock();
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(view.probe.status?.observation.status).toBe("live");
      },
      { timeout: 8_000 },
    );
    // A is still in flight; D, typed now that the feed is live, waits its turn.
    await view.send("D");
    expect(fake.received).toEqual([]);
    await act(async () => {
      fake.release("A");
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(fake.received).toEqual(["A", "D"]);
    });
  } finally {
    view.close();
  }
});

it("reopens at once when the browser comes back online, instead of waiting out the backoff", async () => {
  const fake = droppable("test://online-wakes-backoff");
  const view = mountProbe(fake.session);
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    const opened = fake.opens();
    await act(async () => {
      fake.drop();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("unavailable");
    });
    await act(async () => {
      globalThis.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(fake.opens()).toBe(opened + 1);
      },
      { timeout: 600 },
    );
  } finally {
    view.close();
  }
});

it("starts the backoff over after each successful reopen", async () => {
  const fake = droppable("test://backoff-resets");
  const view = mountProbe(fake.session);
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    const started = Date.now();
    // Without a reset the waits would be 1 s, 2 s, 4 s: seven seconds in all.
    for (let drop = 1; drop <= 3; drop++) {
      const opened = fake.opens();
      await act(async () => {
        fake.drop();
        await Promise.resolve();
      });
      await vi.waitFor(
        () => {
          expect(fake.opens()).toBe(opened + 1);
          expect(view.probe.status?.observation.status).toBe("live");
        },
        { timeout: 3_000 },
      );
    }
    expect(Date.now() - started).toBeLessThan(5_500);
  } finally {
    view.close();
  }
});

/** What the browser client reports when a request never reaches the service. */
function lostRequest(what: string) {
  const cause = new TypeError("Failed to fetch");
  return new ShiitakeError(
    "runtime",
    "unavailable",
    `${what} request failed: ${cause.message}`,
    undefined,
    cause,
  );
}

it("keeps a prompt sent while the network is down and sends it once when the browser is back online", async () => {
  const fake = droppable("test://network-down-live-feed");
  const attempts: string[] = [];
  let online = false;
  const toasts: ParakeetToast[] = [];
  const view = mountProbe(
    {
      ...fake.session,
      command: commandHandler((input) => {
        attempts.push(input.requestId);
        return online
          ? Promise.resolve(accepted("network-command"))
          : Promise.reject(lostRequest("Prompt admission"));
      }),
      withdraw: () =>
        online
          ? Promise.resolve({ status: "unknown" })
          : Promise.reject(lostRequest("Request withdrawal")),
    },
    (toast) => toasts.push(toast),
  );
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    await view.send("Sent in a tunnel");
    await vi.waitFor(() => {
      expect(view.probe.status?.status).toBe("queued");
    });
    // It waits in the thread: no toast, nothing handed back to the draft.
    expect(toasts).toEqual([]);
    expect(view.probe.composer?.draft).toBe("");
    // The feed never noticed, and nobody hammers a service that is not there.
    expect(view.probe.status?.observation.status).toBe("live");
    expect(attempts).toHaveLength(1);
    online = true;
    await act(async () => {
      globalThis.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    await vi.waitFor(
      () => {
        expect(attempts).toHaveLength(2);
      },
      { timeout: 600 },
    );
    expect(new Set(attempts).size).toBe(1);
    expect(toasts).toEqual([]);
  } finally {
    view.close();
  }
});

it("hands the text back in plain words when only the send itself was lost", async () => {
  const fake = droppable("test://one-lost-request");
  const toasts: ParakeetToast[] = [];
  const view = mountProbe(
    {
      ...fake.session,
      command: commandHandler(() =>
        Promise.reject(lostRequest("Prompt admission")),
      ),
    },
    (toast) => toasts.push(toast),
  );
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    await view.send("Too heavy to arrive");
    await vi.waitFor(() => {
      expect(view.probe.composer?.draft).toBe("Too heavy to arrive");
    });
    expect(toasts).toEqual([
      { variant: "error", message: "Not sent: The connection was lost" },
    ]);
  } finally {
    view.close();
  }
});

it("sends the next message after one was handed back, without an empty picture list", async () => {
  const fake = droppable("test://send-after-handed-back");
  const sent: { text: string; hasImages: boolean }[] = [];
  const view = mountProbe({
    ...fake.session,
    command: commandHandler((input) => {
      sent.push({ text: input.text, hasImages: "images" in input });
      return sent.length === 1
        ? Promise.reject(lostRequest("Prompt admission"))
        : Promise.resolve(accepted("second-command"));
    }),
  });
  try {
    await view.render();
    await vi.waitFor(() => {
      expect(view.probe.status?.observation.status).toBe("live");
    });
    await view.send("First");
    await vi.waitFor(() => {
      expect(view.probe.composer?.draft).toBe("First");
    });
    await view.send("First, again");
    // The service refuses `images: []`, so every later message would fail.
    expect(sent).toEqual([
      { text: "First", hasImages: false },
      { text: "First, again", hasImages: false },
    ]);
  } finally {
    view.close();
  }
});
