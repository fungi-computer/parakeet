// @vitest-environment jsdom
import { FailureLine } from "@fungi.computer/caps/components/failure-line";
import { PassThrough } from "node:stream";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  PromptCommand,
  SessionMessage,
  SessionSnapshot,
} from "@fungi.computer/session-wire";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { ParakeetProvider, useComposer, useTimeline } from "../src/headless.js";
import { Parakeet } from "../src/parakeet.js";
import { draftJournal } from "../src/core/draft-storage.js";
import { prepareSessionStore } from "../../shiitake/src/internal/woodstock/index.js";
import { admitStoredCommand } from "../../shiitake/test/fixtures/admission-door.fixture.js";
import { createNativeSqliteOwnerFixture } from "../../shiitake/test/fixtures/native-sqlite-owner.fixture.js";
import type { ParakeetSession } from "../src/session.js";
import {
  accepted,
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
    for (const client of clients) client.clear();
    await Promise.resolve();
  });
  roots.clear();
  clients.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  localStorage.clear();
});

const images: NonNullable<PromptCommand["images"]> = [
  {
    type: "image",
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  },
];

/** Same failure control and composer operation as the browser conversation. */
function FailedTurn({
  onRows,
  onComposer,
}: {
  onRows: (rows: ReturnType<typeof useTimeline>["settled"]) => void;
  onComposer?: (composer: ReturnType<typeof useComposer>) => void;
}) {
  const composer = useComposer();
  onComposer?.(composer);
  const timeline = useTimeline();
  onRows(timeline.settled);
  return (
    <>
      <input
        aria-label="Draft"
        value={composer.draft}
        onChange={(event) => {
          composer.setDraft(event.target.value);
        }}
      />
      {composer.failure === undefined ? null : (
        <FailureLine message="The run failed" onRetry={composer.retry} />
      )}
    </>
  );
}

const newerImages: NonNullable<PromptCommand["images"]> = [
  {
    type: "image",
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6KQAAAABJRU5ErkJggg==",
  },
];
for (const example of [
  {
    name: "consuming an unchanged restored image draft",
    restoredImages: images,
    expectedDraft: "",
    expectedImages: undefined,
  },
  {
    name: "without consuming a same-text draft with newer images",
    restoredImages: newerImages,
    expectedDraft: "Compare this frame.",
    expectedImages: newerImages,
  },
]) {
  it(`retries the failed cargo ${example.name}`, async () => {
    const address = "test://executed-retry/newer-image-draft";
    const text = "Compare this frame.";
    draftJournal(address, localStorage).write({
      draft: text,
      images: example.restoredImages,
      pending: [],
    });
    const snapshot = sessionSnapshot({
      messages: [
        {
          id: "failed-user",
          requestId: "failed-request",
          commandId: "failed-command",
          sequence: 1,
          value: {
            role: "user",
            content: [{ type: "text", text }, ...images],
            timestamp: 1,
          },
        },
      ],
      terminals: [
        { commandId: "failed-command", outcome: "failed", sequence: 2 },
      ],
    });
    const changes = new PassThrough({ objectMode: true });
    const command = vi.fn<Parameters<typeof commandHandler>[0]>(commandResult);
    const session: ParakeetSession = {
      address,
      command: commandHandler(command),
      extension: noExtension,
      read: () => Promise.resolve(snapshot),
      latestPending: () => Promise.resolve(null),
      withdraw: () => Promise.reject(new Error("Retry must not withdraw work")),
      watch: () =>
        Promise.resolve({
          snapshot,
          changes,
          close: () => {
            changes.end();
            return Promise.resolve();
          },
        }),
    };
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.add(client);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.add(root);
    let composer: ReturnType<typeof useComposer> | undefined;
    await settle(() => {
      root.render(
        <QueryClientProvider client={client}>
          <ParakeetProvider session={session}>
            <FailedTurn
              onRows={() => undefined}
              onComposer={(value) => {
                composer = value;
              }}
            />
          </ParakeetProvider>
        </QueryClientProvider>,
      );
    });
    await vi.waitFor(async () => {
      await settle();
      expect(
        container.querySelector(".caps-failure-line button"),
      ).not.toBeNull();
    });
    expect(composer?.draft).toBe(text);
    expect(composer?.images).toEqual(example.restoredImages);
    await settle(() => {
      container
        .querySelector<HTMLButtonElement>(".caps-failure-line button")
        ?.click();
    });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command.mock.calls[0]?.[0]).toMatchObject({ text, images });
    expect(composer?.draft).toBe(example.expectedDraft);
    expect(composer?.images).toEqual(example.expectedImages);
    const persisted = draftJournal(address, localStorage).read();
    expect(persisted.draft).toBe(example.expectedDraft);
    expect(persisted.images).toEqual(example.expectedImages);
  });
}

async function settle(operation?: () => void): Promise<void> {
  await act(async () => {
    operation?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

for (const outcome of ["failed", "interrupted"] satisfies (
  "failed" | "interrupted"
)[]) {
  for (const evicted of [false, true]) {
    for (const text of ["  Retry this exact attached frame.  ", ""]) {
      it(`retries ${outcome} ${text === "" ? "image-only" : "text/image"} cargo through the real control${evicted ? " after live-page eviction" : ""}, without consuming newer typing`, async () => {
        const changes = new PassThrough({ objectMode: true });
        const command =
          vi.fn<Parameters<typeof commandHandler>[0]>(commandResult);
        const prompt: SessionMessage = {
          id: "failed-user",
          commandId: "running-command",
          requestId: "original-admission",
          sequence: 1,
          value: {
            role: "user",
            content: [{ type: "text", text }, ...images],
            timestamp: 1,
          },
        };
        const messages: SessionMessage[] = [prompt];
        let finished = false;
        const snapshot = (): SessionSnapshot =>
          sessionSnapshot({
            status: finished ? "idle" : "streaming",
            cursor: `seq-${String(messages.length)}`,
            oldestCursor: `seq-${String(Math.max(1, messages.length - 199))}`,
            hasMore: messages.length > 200,
            messages: messages.slice(-200),
            terminals: finished
              ? [{ commandId: "running-command", outcome, sequence: 452 }]
              : [],
          });
        const read = vi.fn(() => Promise.resolve(snapshot()));
        const session: ParakeetSession = {
          address: `test://executed-retry/${outcome}/${String(evicted)}/${text === "" ? "image-only" : "text-image"}`,
          command: commandHandler(command),
          extension: noExtension,
          latestPending: () =>
            Promise.reject(new Error("Settled retry is not pending Recall")),
          withdraw: () =>
            Promise.reject(new Error("Retry must not withdraw accepted work")),
          read,
          watch: () =>
            Promise.resolve({
              snapshot: snapshot(),
              changes,
              close: () => {
                changes.end();
                return Promise.resolve();
              },
            }),
        };
        const client = new QueryClient({
          defaultOptions: { queries: { retry: false } },
        });
        clients.add(client);
        const container = document.createElement("div");
        document.body.append(container);
        const root = createRoot(container);
        roots.add(root);
        let rows: ReturnType<typeof useTimeline>["settled"] = [];
        await settle(() => {
          root.render(
            <QueryClientProvider client={client}>
              <ParakeetProvider session={session}>
                <FailedTurn
                  onRows={(next) => {
                    rows = next;
                  }}
                />
              </ParakeetProvider>
            </QueryClientProvider>,
          );
        });
        await vi.waitFor(async () => {
          await settle();
          expect(rows.some(({ id }) => id === prompt.id)).toBe(true);
        });

        if (evicted) {
          for (let batch = 0; batch < 5; batch++) {
            const results: SessionMessage[] = Array.from(
              { length: 90 },
              (_, index) => {
                const sequence = batch * 90 + index + 2;
                return {
                  id: `result-${String(sequence)}`,
                  commandId: "running-command",
                  sequence,
                  data: {},
                  value: {
                    role: "toolResult",
                    toolCallId: `call-${String(sequence)}`,
                    toolName: "execute",
                    content: [{ type: "text", text: "done" }],
                    isError: false,
                    timestamp: sequence,
                  },
                };
              },
            );
            messages.push(...results);
            await settle(() => {
              changes.write(
                sessionFrame({
                  kind: "update",
                  delivery: "live",
                  cursor: `seq-${String(messages.length)}`,
                  messages: results,
                  terminals: [],
                  pending: { total: 0, prompts: [], hasMore: false },
                  status: "streaming",
                }),
              );
            });
          }
          await vi.waitFor(async () => {
            await settle();
            expect(read).toHaveBeenCalled();
            expect(rows.some(({ id }) => id === prompt.id)).toBe(false);
          });
        }
        finished = true;
        await settle(() => {
          changes.write(
            sessionFrame({
              kind: "update",
              delivery: "live",
              cursor: "seq-452",
              messages: [],
              terminals: snapshot().terminals,
              pending: { total: 0, prompts: [], hasMore: false },
              status: "idle",
            }),
          );
        });
        await vi.waitFor(async () => {
          await settle();
          expect(
            container.querySelector(".caps-failure-line button"),
          ).not.toBeNull();
        });
        const input = container.querySelector("input");
        if (input === null) throw new Error("Draft input is unavailable");
        await settle(() => {
          const setValue = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )?.set?.bind(input);
          if (setValue === undefined)
            throw new Error("Input setter unavailable");
          setValue("A newer unsent draft");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await settle(() => {
          container
            .querySelector<HTMLButtonElement>(".caps-failure-line button")
            ?.click();
        });
        expect(command).toHaveBeenCalledTimes(1);
        const submitted = command.mock.calls[0]?.[0];
        expect(submitted).toMatchObject({ text, images });
        expect(submitted?.requestId).toBeTruthy();
        expect(submitted?.requestId).not.toBe(prompt.requestId);
        expect(input.value).toBe("A newer unsent draft");
      });
    }
  }
}

/** A failed prompt, then what people said without starting a run. */
function answeredAfterFailure(options: Readonly<{ errorRow: boolean }>) {
  const said = (
    id: string,
    sequence: number,
    text: string,
    commandId: string | null,
  ): SessionMessage => ({
    id,
    requestId: `request-${id}`,
    commandId,
    sequence,
    value: {
      role: "user",
      content: [{ type: "text", text }],
      timestamp: sequence,
    },
  });
  const failed: SessionMessage = {
    id: "failed-answer",
    requestId: "request-failed-answer",
    commandId: "failed-command",
    sequence: 2,
    value: {
      role: "assistant",
      content: [],
      api: "test",
      provider: "test",
      model: "test",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "error",
      errorMessage: "Provider stopped",
      timestamp: 2,
    },
  };
  const question = said("question", 1, "Are you open?", "failed-command");
  return sessionSnapshot({
    messages: [
      question,
      ...(options.errorRow ? [failed] : []),
      said("later", 4, "Hello?", null),
    ],
    terminals: [
      { commandId: "failed-command", outcome: "failed", sequence: 3 },
    ],
  });
}

async function shown(
  snapshot: SessionSnapshot,
  props: Readonly<{ retryRuns?: boolean }> = {},
) {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(600);
  const changes = new PassThrough({ objectMode: true });
  const session: ParakeetSession = {
    address: `test://stopped/${String(Math.random())}`,
    command: commandHandler(commandResult),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    watch: () =>
      Promise.resolve({
        snapshot,
        changes,
        close: () => {
          changes.end();
          return Promise.resolve();
        },
      }),
  };
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.add(client);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  act(() => {
    root.render(
      <QueryClientProvider client={client}>
        <Parakeet session={session} {...props} />
      </QueryClientProvider>,
    );
  });
  await vi.waitFor(() => {
    expect(container.textContent).toContain("Are you open?");
  });
  return {
    text: container.textContent,
    retries: [...container.querySelectorAll("button")].filter((button) =>
      /retry/iu.test(
        `${button.getAttribute("aria-label") ?? ""} ${button.textContent}`,
      ),
    ).length,
  };
}

it("does not repeat a failed run under a message that started none", async () => {
  const view = await shown(answeredAfterFailure({ errorRow: true }));
  expect(view.text).toContain("Hello?");
  expect(view.text).not.toContain("The Agent stopped");
});

it("still says that a run stopped when no row of its own does", async () => {
  const view = await shown(answeredAfterFailure({ errorRow: false }));
  expect(view.text).toContain("The Agent stopped");
  expect(view.retries).toBe(1);
});

it("offers no Retry where a prompt is the person's own reply", async () => {
  const stopped = answeredAfterFailure({ errorRow: false });
  const view = await shown(stopped, { retryRuns: false });
  expect(view.text).toContain("The Agent stopped");
  expect(view.retries).toBe(0);
});

it("two tabs retry the same failed answer under one new request identity", async () => {
  const snapshot = sessionSnapshot({
    messages: [
      {
        id: "credit-user",
        requestId: "credit-original",
        commandId: "credit-command",
        sequence: 1,
        value: {
          role: "user",
          content: [{ type: "text", text: "A plain test answer" }],
          timestamp: 1,
        },
      },
    ],
    terminals: [
      { commandId: "credit-command", outcome: "failed", sequence: 2 },
    ],
  });
  const fixture = createNativeSqliteOwnerFixture();
  onTestFinished(() => {
    fixture.close();
  });
  prepareSessionStore(fixture.owner);
  const enqueue = vi.fn();
  const command = vi.fn<Parameters<typeof commandHandler>[0]>((input) => {
    const admitted = admitStoredCommand(
      fixture.owner,
      "same-session-two-tabs",
      input,
      {
        enqueue,
        origin: { kind: "user", via: "person" },
      },
    );
    return Promise.resolve(accepted(admitted.accepted.commandId));
  });
  const session: ParakeetSession = {
    address: "test://credit-retry/same-session-two-tabs",
    command: commandHandler(command),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.reject(new Error("No withdrawal expected")),
    watch: () => {
      const changes = new PassThrough({ objectMode: true });
      return Promise.resolve({
        snapshot,
        changes,
        close: () => {
          changes.end();
          return Promise.resolve();
        },
      });
    },
  };
  const composers: (ReturnType<typeof useComposer> | undefined)[] = [];
  for (let tab = 0; tab < 2; tab++) {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    clients.add(client);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.add(root);
    await settle(() => {
      root.render(
        <QueryClientProvider client={client}>
          <ParakeetProvider session={session}>
            <FailedTurn
              onRows={() => undefined}
              onComposer={(value) => {
                composers[tab] = value;
              }}
            />
          </ParakeetProvider>
        </QueryClientProvider>,
      );
    });
  }
  await vi.waitFor(async () => {
    await settle();
    expect(composers.map((composer) => composer?.failure)).toEqual([
      "failed",
      "failed",
    ]);
  });
  await settle(() => {
    composers[0]?.retry();
    composers[1]?.retry();
  });
  await vi.waitFor(() => {
    expect(command).toHaveBeenCalled();
  });
  const requests = command.mock.calls.map(([input]) => ({
    requestId: input.requestId,
    text: input.text,
  }));
  expect(requests).toHaveLength(2);
  expect(enqueue).toHaveBeenCalledOnce();
  expect(new Set(requests.map(({ requestId }) => requestId))).toEqual(
    new Set(["retry:credit-command"]),
  );
  expect(requests.map(({ text }) => text)).toEqual([
    "A plain test answer",
    "A plain test answer",
  ]);
});
