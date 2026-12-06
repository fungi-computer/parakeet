// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ParakeetProvider, useComposer, useStatus } from "../src/headless.js";
import type { ParakeetSession } from "../src/session.js";
import type { SessionFrame } from "@fungi.computer/session-wire";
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

it("sends a prompt under the request ID the caller names, and under a fresh one otherwise", async () => {
  const snapshots = sessionSnapshot();
  const sent: string[] = [];
  const session: ParakeetSession = {
    address: "test://send-request-id",
    extension: noExtension,
    command: commandHandler((input) => {
      sent.push(input.requestId);
      return Promise.resolve(accepted(`command-${String(sent.length)}`));
    }),
    read: () => Promise.resolve(snapshots),
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    watch: () =>
      Promise.resolve({
        snapshot: snapshots,
        changes: {
          [Symbol.asyncIterator]: () => ({
            next: () =>
              new Promise<IteratorResult<SessionFrame>>(() => undefined),
          }),
        },
        close: () => Promise.resolve(),
      }),
  };
  let composer: ReturnType<typeof useComposer> | undefined;
  let status: ReturnType<typeof useStatus> | undefined;
  function Probe() {
    composer = useComposer();
    status = useStatus();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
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
      composer?.setDraft("Set me up");
      await Promise.resolve();
    });
    await act(async () => {
      composer?.send("steer", "setup-request-1");
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(sent).toEqual(["setup-request-1"]);
    });
    await act(async () => {
      composer?.setDraft("Another");
      await Promise.resolve();
    });
    await act(async () => {
      composer?.send();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]).not.toBe("setup-request-1");
    expect(sent[1]).toMatch(/\S/u);
    // A prompt sent as its own delivery never touches the person's draft.
    await act(async () => {
      composer?.setDraft("Half-typed answer");
      await Promise.resolve();
    });
    await act(async () => {
      composer?.sendPrompt("Set me up", "setup-request-2");
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(sent).toContain("setup-request-2");
    });
    expect(composer?.draft).toBe("Half-typed answer");
  } finally {
    act(() => {
      root.unmount();
    });
  }
});
