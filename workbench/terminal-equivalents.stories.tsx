import type { Story, StoryDefault } from "@ladle/react";
import { useRef, useState, type ReactNode } from "react";
import {
  ChatComposer,
  type ChatComposerProps,
} from "../src/components/ChatComposer.js";
import { TimelineItem } from "../src/components/TimelineItem.js";
import { ParakeetHostFactsContext } from "../src/host-facts.js";
import { ClientRows } from "../src/components/ClientRows.js";
import type { ClientContributionV1 } from "@fungi.computer/shiitake/client-entry";
import {
  commandHandler,
  commandResult,
  noExtension,
  sessionSnapshot,
  type FixtureGoal,
} from "../test/fixtures/session.fixture.js";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ParakeetProvider } from "../src/headless.js";
import type { ParakeetSession } from "../src/session.js";
import { z } from "zod";
import "@fungi.computer/parakeet/styles.css";

export default {
  title: "Parakeet / Terminal Equivalents",
} satisfies StoryDefault;
function composer(
  initial: ChatComposerProps["status"],
  extra: Partial<
    Pick<ChatComposerProps, "admissionError" | "draft" | "usage">
  > = {},
): Story {
  return () => {
    const [status, setStatus] = useState(initial);
    const [draft, setDraft] = useState(extra.draft ?? "");
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    return (
      <main className="mx-auto flex min-h-96 w-full max-w-[48rem] flex-col justify-end p-md">
        <ChatComposer
          {...extra}
          queuedRecall={undefined}
          draft={draft}
          model={{ provider: "fungi", model: "@fungi/luna" }}
          status={status}
          viewState={{ kind: "idle" }}
          textareaRef={textareaRef}
          onChange={setDraft}
          onSend={() => {
            setStatus("sending");
            setDraft("");
          }}
          onAbort={() => {
            setStatus("idle");
          }}
          usage={extra.usage ?? { tokens: 18452, cost: 0.0347 }}
        />
      </main>
    );
  };
}
export const EmptyComposer = composer("idle", {
  usage: { tokens: 0, cost: 0 },
});
export const Draft = composer("idle", {
  draft: "Make the rain slower and keep the frog's jump height the same.",
});
export const LongDraft = composer("idle", {
  draft:
    "Update the garden plan:\n\n- Keep the shade-loving ferns by the wall.\n- Move the seed library closer to the entrance.\n- Leave a clear path for wheelchairs and prams.\n\nShow me the changes before publishing.",
});
export const Sending = composer("sending");
export const Thinking = composer("thinking");
export const Streaming = composer("streaming");
export const Queued = composer("queued", {
  draft: "When this finishes, add keyboard controls.",
});
export const Cancelling = composer("cancelling");
export const Retrying = composer("retrying");
export const Disconnected = composer("disconnected");
export const QueueFull = composer("thinking", {
  admissionError: "queue_full",
  draft: "Please check the final result at phone width.",
});
/** An idle Session: the rows read their interaction store from the provider's scope. */
const idleSession: ParakeetSession = {
  address: "workbench://parakeet/terminal-equivalents",
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  command: commandHandler(commandResult),
  extension: noExtension,
  read: () => Promise.resolve(sessionSnapshot()),
  watch: () =>
    Promise.resolve({
      snapshot: sessionSnapshot(),
      changes: {
        [Symbol.asyncIterator]: () => ({
          next: () => new Promise(() => undefined),
          return: () => Promise.resolve({ done: true, value: undefined }),
        }),
      },
      close: () => Promise.resolve(),
    }),
};
const queryClient = new QueryClient();
function goal(
  initial: FixtureGoal["state"],
  offline = false,
  above?: ReactNode,
): Story {
  return () => {
    const [state, setState] = useState(initial);
    const rows: ClientContributionV1["panel"] = [
      {
        id: "goal",
        title:
          "Build and preview the field-notes App, then wait for my approval before publishing.",
        detail: `Goal · ${state}`,
        tone: state === "paused" ? "attention" : undefined,
        actions:
          state === "active" || state === "paused"
            ? [
                {
                  id: "change",
                  label: state === "active" ? "Pause goal" : "Resume goal",
                  input: { action: state === "active" ? "pause" : "resume" },
                },
              ]
            : [],
      },
      ...(state === "blocked"
        ? [
            {
              id: "reason",
              title: "The Computer needs access to the repository.",
            },
          ]
        : []),
    ];
    return (
      <QueryClientProvider client={queryClient}>
        <ParakeetProvider session={idleSession}>
          <div className="parakeet mx-auto max-w-[48rem] p-md">
            {above}
            <ClientRows
              entryId="example"
              rows={rows}
              actions={{
                state: new Map(),
                enabled: !offline,
                execute: (_entryId, action) => {
                  const input = z
                    .object({ action: z.enum(["pause", "resume"]) })
                    .parse(action.input);
                  setState(input.action === "pause" ? "paused" : "active");
                  return Promise.resolve();
                },
              }}
            />
          </div>
        </ParakeetProvider>
      </QueryClientProvider>
    );
  };
}
export const ActiveGoal = goal("active");
export const PausedGoal = goal("paused");
export const CompletedGoal = goal("complete");
export const BlockedGoal = goal("blocked");
export const DisconnectedGoal = goal("active", true);
/** A credit failure sits on the same left edge as the goal row under it. */
export const CreditFailureBesideGoal = goal(
  "paused",
  false,
  <ParakeetHostFactsContext.Provider value={{ addCredit: () => undefined }}>
    <TimelineItem
      item={{
        id: "error-credit",
        kind: "assistant_message",
        isError: true,
        pending: false,
        at: 1,
        text: "Your Team doesn’t have enough credit free for this. Add credit or start Microdose in [Billing](https://hub.example/billing).",
        modelFailure: {
          provider: "fungi",
          cause: { code: "insufficient_credit" },
        },
        usage: { cost: 0, tokens: 0 },
      }}
    />
  </ParakeetHostFactsContext.Provider>,
);
