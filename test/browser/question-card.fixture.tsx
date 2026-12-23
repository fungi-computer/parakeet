import { Toaster, showNotice } from "@fungi.computer/caps/components/toaster";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import * as Schema from "effect/Schema";
import { defineClientEntry } from "@fungi.computer/shiitake/client-entry";
import { ExtensionId } from "@fungi.computer/session-wire/extension-contract";
import { type Json } from "@fungi.computer/session-wire/extensions";
import type {
  SessionExtensionSlots,
  SessionFrame,
} from "@fungi.computer/session-wire";

import { Parakeet } from "../../src/parakeet.js";
import type { ParakeetSession } from "../../src/session.js";
import {
  commandHandler,
  commandResult,
  sessionFrame,
  sessionSnapshot,
} from "../fixtures/session.fixture.js";

const search = new URLSearchParams(globalThis.location.search);
const approval = search.has("approval");
const refusal = search.has("refused")
  ? "The App or its permissions changed since this card was shown. Ask for a new card."
  : undefined;
const notices: string[] = [];
Reflect.set(globalThis, "questionNotices", notices);
const chosenLabel = approval
  ? "Tourtois: Add a widget to your dashboard · M"
  : (search.get("choice") ?? "Explore together");
const questionTitle = approval
  ? "Approve this change?"
  : (search.get("question") ??
    (search.has("long")
      ? "What should I help you with, and how do you like updates? ".repeat(12)
      : "What brings you here?"));
// "?several" asks three questions at once: the dock shows the first of three.
const asks = search.has("several")
  ? [questionTitle, "How do you like updates?", "Is there a project?"]
  : [questionTitle];
const answers: Json[] = [];
Reflect.set(globalThis, "questionAnswers", answers);

// One ask, asked by one tool call. The client entry is the question
// extension's shape: a card while the ask is open, and afterwards the person's
// answer to that call in their own words.
type Phase = "quiet" | "asking" | "answered";
const callId = "call-ask";

const entry = defineClientEntry(
  {
    id: ExtensionId.make("question-proof"),
    commands: {},
    projection: { schema: Schema.String },
  },
  {
    describeToolCall: (id, view) =>
      view.status === "running" && view.value === "answered" && id === callId
        ? { text: chosenLabel, own: true }
        : undefined,
    contribute: (view) => ({
      chips: [],
      panel:
        view.status !== "running" || view.value !== "asking"
          ? []
          : asks.map((ask, index) => ({
              id: `ask-${String(index + 1)}`,
              title: ask,
              detail: approval
                ? "Tourtois: Add a widget to your dashboard · M · Skip"
                : "Explore together · Plan a project",
              tone: "attention" as const,
              actions: [
                {
                  id: "answerFlow",
                  label: "Answer",
                  input: {
                    askId: `ask-${String(index + 1)}`,
                    toolCallId: callId,
                  },
                  awaiting: "question" as const,
                },
              ],
            })),
      timeline: { cells: [], omitted: 0 },
      waiting: null,
    }),
  },
);

const slots = (phase: Phase): SessionExtensionSlots => ({
  "question-proof": {
    status: "running",
    revision: `sha256:${phase}`,
    value: phase,
    catalog: {
      protocol: "whistle.catalog/v1",
      commands: [
        { id: "answerFlow", title: "Answer", category: "Conversation" },
      ],
    },
  },
});

const decisionPrompt = {
  type: "decision",
  ...(search.has("long")
    ? {
        message: "The Agent has a question",
        body: questionTitle,
        details: [{ label: "Question", value: questionTitle }],
      }
    : { message: questionTitle }),
  options: [
    {
      value: chosenLabel,
      label: chosenLabel,
      description: approval
        ? 'Based on: none · Gill id: inbox · Scope: member · Size: M · Surface id: "default:app_grove"'
        : "I will share my goal in my own words.",
    },
    {
      value: approval ? "Skip" : "Plan a project",
      label: approval ? "Skip" : "Plan a project",
      description: approval
        ? "Leave my dashboard as it is."
        : "Start from something I want to build.",
    },
  ],
  other: { label: "Other…", maxLength: 100 },
};

const decision: Json = {
  type: "prompt",
  prompt: approval
    ? { ...decisionPrompt, submitOnSelect: true }
    : decisionPrompt,
  next: {
    arguments: {
      stage: "decision",
      askId: "ask-1",
      requestId: "r",
      index: 0,
      answers: {},
    },
    answer: "answer",
  },
};

const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};
const history = [
  {
    id: "user-1",
    commandId: "c1",
    sequence: 1,
    value: { role: "user" as const, content: "Set me up", timestamp: 1 },
  },
  {
    id: "assistant-1",
    commandId: "c1",
    sequence: 2,
    value: {
      role: "assistant" as const,
      api: "pi",
      provider: "faux",
      model: "faux",
      content: [
        {
          type: "text" as const,
          text: approval
            ? "You can add Inbox to your dashboard."
            : "First I would like to know what brings you here.",
        },
        {
          type: "toolCall" as const,
          id: callId,
          name: "execute",
          arguments: { code: "return await env.question.ask({});" },
        },
      ],
      stopReason: "toolUse" as const,
      timestamp: 2,
      usage,
    },
  },
];
const result = {
  id: "result-1",
  commandId: null,
  sequence: 3,
  value: {
    role: "toolResult" as const,
    toolCallId: callId,
    toolName: "execute",
    content: [{ type: "text" as const, text: chosenLabel }],
    isError: false,
    timestamp: 3,
  },
};

const isAnswer = Schema.is(
  Schema.Struct({ stage: Schema.Literal("decision"), answer: Schema.Unknown }),
);

// Each watch owns its subscription, including Ladle's mount/unmount cycle.
const watchers = new Set<(frame: SessionFrame) => void>();
function watch() {
  const queued: SessionFrame[] = [];
  let waiting: ((result: IteratorResult<SessionFrame>) => void) | undefined;
  let closed = false;
  const receive = (frame: SessionFrame) => {
    const resolve = waiting;
    waiting = undefined;
    if (resolve === undefined) queued.push(frame);
    else resolve({ done: false, value: frame });
  };
  watchers.add(receive);
  const close = () => {
    closed = true;
    watchers.delete(receive);
    waiting?.({ done: true, value: undefined });
    waiting = undefined;
    return Promise.resolve();
  };
  const changes: AsyncIterable<SessionFrame> = {
    [Symbol.asyncIterator]: () => ({
      next: () => {
        if (closed) return Promise.resolve({ done: true, value: undefined });
        const frame = queued.shift();
        return frame === undefined
          ? new Promise((resolve) => {
              waiting = resolve;
            })
          : Promise.resolve({ done: false, value: frame });
      },
      return: async () => {
        await close();
        return { done: true, value: undefined };
      },
    }),
  };
  return Promise.resolve({ snapshot, changes, close });
}
const push = (phase: Phase, messages: typeof history | [typeof result]) => {
  const frame = sessionFrame({
    kind: "update",
    delivery: "live",
    cursor: null,
    messages,
    terminals: [],
    status: "idle",
    pending: { total: 0, prompts: [], hasMore: false },
    extensions: slots(phase),
  });
  snapshot = sessionSnapshot({
    extensions: slots(phase),
    messages: phase === "answered" ? [...history, result] : history,
  });
  for (const receive of watchers) receive(frame);
};
// The Agent asks: its turn is already on the page, then the card opens.
Reflect.set(globalThis, "setAsking", (asking: boolean) => {
  push(asking ? "asking" : "quiet", []);
});

// "?empty" opens the conversation before anything is said, for its starter text.
let snapshot = sessionSnapshot({
  extensions: slots("quiet"),
  messages: search.has("empty") ? [] : history,
});
const session: ParakeetSession = {
  address: "test://question-card",
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  command: commandHandler(commandResult),
  // Sending the answer closes the ask and returns its result to the Agent.
  extension: () => ({
    call: (_command: string, args: Json) => {
      const answered = isAnswer(args);
      if (answered) {
        answers.push(args);
        if (refusal !== undefined) return Promise.reject(new Error(refusal));
        push("answered", [result]);
        return Promise.resolve({
          type: "done",
          notice: { type: "success", message: "Answer sent." },
        });
      }
      return Promise.resolve(decision);
    },
  }),
  read: () => Promise.resolve(snapshot),
  watch,
};

export function QuestionCardFixture() {
  const [query] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={query}>
      <Parakeet
        session={session}
        clients={[entry]}
        onToast={(notice) => {
          notices.push(notice.message);
          showNotice(
            { message: notice.message, tone: notice.variant },
            "question-proof",
          );
        }}
      />
      <Toaster id="question-proof" />
    </QueryClientProvider>
  );
}
