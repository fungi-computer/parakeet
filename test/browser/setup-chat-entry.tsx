import { createRoot } from "react-dom/client";
import { Toaster, showNotice } from "@fungi.computer/caps/components/toaster";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { defineClientEntry } from "@fungi.computer/shiitake/client-entry";
import { ExtensionId } from "@fungi.computer/session-wire/extension-contract";
import { type Json } from "@fungi.computer/session-wire/extensions";
import type {
  SessionExtensionSlots,
  SessionFrame,
} from "@fungi.computer/session-wire";

import goalClient from "../../../shiitake-extensions/src/goal/client.js";
import { GoalProjection } from "../../../shiitake-extensions/src/goal/contract.js";
import { Parakeet } from "../../src/parakeet.js";
import type { ParakeetSession } from "../../src/session.js";
import {
  commandHandler,
  commandResult,
  sessionFrame,
  sessionSnapshot,
} from "../fixtures/session.fixture.js";

const host = document.querySelector<HTMLElement>("#root");
if (host === null) throw new Error("question card fixture root is missing");

const search = new URLSearchParams(globalThis.location.search);
const approval = search.has("approval");
const refusal = search.has("refused")
  ? "The App or its permissions changed since this card was shown. Ask for a new card."
  : undefined;
const notices: string[] = [];
Reflect.set(globalThis, "questionNotices", notices);
const chosenLabel = approval
  ? "Tourtois: Add a widget to your dashboard · M"
  : "Explore together";
const questionTitle = approval
  ? "Approve this change?"
  : "What brings you here?";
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
      view.status !== "running" || id !== callId
        ? undefined
        : view.value === "answered"
          ? { text: chosenLabel, own: true }
          : view.value === "asking"
            ? { text: "Waiting for your answer", own: false }
            : undefined,
    contribute: (view) => ({
      chips: [],
      panel:
        view.status !== "running" || view.value !== "asking"
          ? []
          : [
              {
                id: "ask-1",
                title: questionTitle,
                detail: approval
                  ? "Tourtois: Add a widget to your dashboard · M · Skip"
                  : "Explore together · Plan a project",
                tone: "attention",
                actions: [
                  {
                    id: "answerFlow",
                    label: "Answer",
                    input: { askId: "ask-1", toolCallId: callId },
                    awaiting: "question",
                  },
                ],
              },
            ],
      timeline: { cells: [], omitted: 0 },
      waiting: null,
    }),
  },
);

const pausedGoal = Schema.encodeSync(GoalProjection)({
  goal: {
    revision: "set:setup",
    objective:
      "Finish setting up for you, including your first useful result, a name card and widget approvals.",
    state: "paused",
    startedAt: Date.parse("2026-12-06T01:20:00.000Z"),
    pauseCause: { kind: "cancelled", detail: null },
  },
  ended: [],
  omitted: 0,
});

const slots = (phase: Phase): SessionExtensionSlots => ({
  "botanical-session-goal": {
    status: "running",
    revision: "sha256:goal",
    // SAFETY: the schema's encoded form is plain JSON by construction.
    value: pausedGoal as Json,
    catalog: {
      protocol: "whistle.catalog/v1",
      commands: [{ id: "goal", title: "Goal", category: "Conversation" }],
    },
  },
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
  message: questionTitle,
  options: [
    {
      value: chosenLabel,
      label: chosenLabel,
      description: approval
        ? '{"basedOn":3,"gillId":"inbox","scope":"member","size":"M","surfaceId":"grove"}'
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

const waiting: ((result: IteratorResult<SessionFrame>) => void)[] = [];
const queued: SessionFrame[] = [];
const changes: AsyncIterable<SessionFrame> = {
  [Symbol.asyncIterator]: () => ({
    next: () => {
      const frame = queued.shift();
      return frame === undefined
        ? new Promise((resolve) => waiting.push(resolve))
        : Promise.resolve({ done: false, value: frame });
    },
    return: () => Promise.resolve({ done: true, value: undefined }),
  }),
};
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
  const resolve = waiting.shift();
  if (resolve === undefined) queued.push(frame);
  else resolve({ done: false, value: frame });
};
// The Agent asks: its turn is already on the page, then the card opens.
Reflect.set(globalThis, "setAsking", (asking: boolean) => {
  push(asking ? "asking" : "quiet", []);
});

// "?empty" opens the conversation before anything is said, for its starter text.
const snapshot = sessionSnapshot({
  extensions: slots("quiet"),
  messages: globalThis.location.search === "?empty" ? [] : history,
});
const session: ParakeetSession = {
  address: "test://question-card",
  latestPending: () => Promise.resolve(null),
  withdraw: () => Promise.resolve({ status: "unknown" }),
  command: commandHandler(
    search.has("hang") ? () => new Promise(() => undefined) : commandResult,
  ),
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
  watch: () =>
    Promise.resolve({ snapshot, changes, close: () => Promise.resolve() }),
};

createRoot(host).render(
  <QueryClientProvider client={new QueryClient()}>
    <Parakeet
      session={session}
      clients={[entry, goalClient]}
      onToast={(notice) => {
        notices.push(notice.message);
        showNotice(
          { message: notice.message, tone: notice.variant },
          "question-proof",
        );
      }}
    />
    <Toaster id="question-proof" />
  </QueryClientProvider>,
);
