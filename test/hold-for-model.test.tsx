// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useComposer, useHeldHostFacts } from "../src/composer.js";
import type { ComposerController } from "../src/conversation.js";
import { ParakeetProvider } from "../src/headless.js";
import { goOnOnceConnected } from "../src/host-facts.js";
import type { ParakeetSession } from "../src/session.js";
import {
  commandHandler,
  commandResult,
  noExtension,
  sessionFrame,
  sessionSnapshot,
} from "./fixtures/session.fixture.js";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
const mounted: (() => void)[] = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
});

const picture = { type: "image", data: "aGk=", mimeType: "image/png" } as const;

/** One open conversation and the window its host answers each press with. */
async function conversation(name: string) {
  const snapshot = sessionSnapshot();
  const session: ParakeetSession = {
    latestPending: () => Promise.resolve(null),
    withdraw: () => Promise.resolve({ status: "unknown" }),
    address: `test://parakeet/hold/${name}`,
    command: commandHandler(commandResult, commandResult, commandResult),
    extension: noExtension,
    read: () => Promise.resolve(snapshot),
    watch: () =>
      Promise.resolve({
        snapshot,
        changes: (async function* () {
          yield sessionFrame({ kind: "heartbeat" });
          await new Promise(() => undefined);
        })(),
        close: () => Promise.resolve(),
      }),
  };
  const answers: ((connected: boolean) => void)[] = [];
  const connectModel = () =>
    new Promise<boolean>((resolve) => {
      answers.push(resolve);
    });
  let composer: ComposerController | undefined;
  let held: (() => Promise<boolean>) | undefined;
  function Probe() {
    composer = useComposer();
    held = useHeldHostFacts({ connectModel }).connectModel;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ParakeetProvider session={session}>
          <Probe />
        </ParakeetProvider>
      </QueryClientProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  let open = true;
  const leave = () => {
    if (!open) return;
    open = false;
    act(() => {
      root.unmount();
    });
  };
  mounted.push(leave);
  return {
    leave,
    composer: () => {
      if (!composer) throw new Error("not mounted");
      return composer;
    },
    /** Press "Connect a model" for something that waits to be sent. */
    press: () => {
      const send = vi.fn();
      const connect = held;
      if (!connect) throw new Error("no window to connect a model");
      let done: Promise<void> | undefined;
      act(() => {
        done = goOnOnceConnected(connect, send);
      });
      return { send, done };
    },
    /** The host's answer: a model is there, or the window closed without one. */
    answer: async (connected: boolean) => {
      await act(async () => {
        for (const resolve of answers.splice(0)) resolve(connected);
        await Promise.resolve();
      });
    },
  };
}

it("sends what waited once a model is connected", async () => {
  const chat = await conversation("happy");
  const press = chat.press();
  await chat.answer(true);
  await press.done;
  expect(press.send).toHaveBeenCalledOnce();
});

it("sends nothing from a conversation whose window closed without a key, when one is added from another", async () => {
  const refused = await conversation("refused");
  const other = await conversation("other");
  const first = refused.press();
  await refused.answer(false);
  const second = other.press();
  await other.answer(true);
  await refused.answer(true);
  await Promise.all([first.done, second.done]);
  expect(first.send).not.toHaveBeenCalled();
  expect(second.send).toHaveBeenCalledOnce();
});

it("keeps conversations side by side apart", async () => {
  const left = await conversation("left");
  const right = await conversation("right");
  const one = left.press();
  const two = right.press();
  act(() => {
    right.composer().setDraft("something else");
  });
  await left.answer(true);
  await right.answer(true);
  await Promise.all([one.done, two.done]);
  expect(one.send).toHaveBeenCalledOnce();
  expect(two.send).not.toHaveBeenCalled();
});

it.each([
  [
    "a picture is added",
    (composer: ComposerController) => {
      composer.setImages([picture]);
    },
  ],
  [
    "another message is sent",
    (composer: ComposerController) => {
      composer.sendPrompt("Something else", "other-request");
      composer.setDraft("x");
      composer.send();
    },
  ],
])("drops the wait when %s", async (_change, change) => {
  const chat = await conversation("changed");
  const press = chat.press();
  act(() => {
    change(chat.composer());
  });
  await chat.answer(true);
  await press.done;
  expect(press.send).not.toHaveBeenCalled();
});

it("sends only for the last press", async () => {
  const chat = await conversation("twice");
  const first = chat.press();
  const second = chat.press();
  await chat.answer(true);
  await Promise.all([first.done, second.done]);
  expect(first.send).not.toHaveBeenCalled();
  expect(second.send).toHaveBeenCalledOnce();
});

it("drops the wait when the person leaves the conversation", async () => {
  const chat = await conversation("left-behind");
  const press = chat.press();
  chat.leave();
  await chat.answer(true);
  await press.done;
  expect(press.send).not.toHaveBeenCalled();
});
