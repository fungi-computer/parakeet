import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { remoteSessionUpload } from "@fungi.computer/session-wire/uploads";
import { Toaster, toast } from "@fungi.computer/caps/components/toaster";

import { ParakeetProvider } from "../../src/headless.js";
import { ParakeetView } from "../../src/parakeet.js";
import type { ParakeetSession } from "../../src/session.js";
import {
  commandHandler,
  commandResult,
  noExtension,
  sessionSnapshot,
} from "../fixtures/session.fixture.js";

declare global {
  var sentPrompts: string[];
}
globalThis.sentPrompts = [];

// The real upload client against the proof's own server.
const upload = remoteSessionUpload(
  new URL("/sessions/proof/uploads", globalThis.location.href).href,
  (input, init) => fetch(input, init),
);
const snapshot = sessionSnapshot();
const session: ParakeetSession = {
  address: "proof://chat-files",
  command: commandHandler(
    (input) => {
      globalThis.sentPrompts.push(input.text);
      return commandResult(input);
    },
    (input) => commandResult(input),
    (input) => commandResult(input),
  ),
  extension: noExtension,
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  read: () => Promise.resolve(snapshot),
  watch: () =>
    Promise.resolve({
      snapshot,
      changes: {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise<never>(() => undefined),
          return: () => Promise.resolve({ done: true, value: undefined }),
        }),
      },
      close: () => Promise.resolve(),
    }),
  uploads: () => Promise.resolve(upload),
};

const root = document.querySelector<HTMLElement>("#root");
if (root === null) throw new Error("chat files fixture root is missing");
createRoot(root).render(
  <QueryClientProvider client={new QueryClient()}>
    <ParakeetProvider
      session={session}
      onToast={({ message }) => toast.error(message)}
    >
      <ParakeetView />
    </ParakeetProvider>
    <Toaster position="top-center" />
  </QueryClientProvider>,
);
