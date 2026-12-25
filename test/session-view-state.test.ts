import {
  heldCreditReason,
  type SessionActivity,
  type SessionProgress,
  type SessionTerminal,
} from "@fungi.computer/session-wire";
import { expect, it } from "vitest";

import {
  creditWaitLine,
  sameSessionViewState,
  sessionActivityStatus,
  sessionStateLabel,
  sessionViewState,
  type SessionViewFacts,
  type SessionViewState,
} from "../src/core/session-view-state.js";
import { runStopSentence } from "../src/core/stop-cause.js";
import {
  idleFacts,
  queuedFacts,
  runningFacts,
} from "./fixtures/session.fixture.js";

const progress = (text: string): SessionProgress => ({
  messageId: "assistant-1",
  revision: 1,
  text,
  thinking: "",
  textTruncated: false,
  thinkingTruncated: false,
  textOffset: 0,
  thinkingOffset: 0,
});

const terminal = (
  outcome: SessionTerminal["outcome"],
  sequence: number,
  diagnostic: string | null = null,
): SessionTerminal => ({
  commandId: "command-" + String(sequence),
  outcome,
  sequence,
  diagnostic,
});

const facts = (
  activity: SessionActivity,
  terminals: readonly SessionTerminal[] = [],
  active: SessionProgress | null = null,
): SessionViewFacts => ({ activity, terminals, progress: active });

const retry = {
  attempt: 2,
  maxAttempts: 4,
  delayMs: 3_000,
  errorMessage: "503 Service Unavailable",
  scheduledAt: 10_000,
};

it("never says that an unknown state is at rest or running", () => {
  const activity = { ...idleFacts, queue: { state: "unknown" as const } };
  const view = sessionViewState(facts(activity, [terminal("completed", 1)]));
  expect(view).toEqual({ kind: "unknown" });
  expect(sessionActivityStatus(view)).toBe("unknown");
  expect(sessionStateLabel(view, true)).toBe("unknown");
});

it("labels activity without turning executor identity into a queued-behind label", () => {
  expect(sessionStateLabel({ kind: "thinking" })).toBe("thinking");
  expect(sessionStateLabel({ kind: "cancelling" })).toBe("cancelling");
  expect(sessionStateLabel({ kind: "responding" })).toBe("streaming");
  expect(sessionStateLabel({ kind: "running_tool", tool: "execute" })).toBe(
    "executing",
  );
  expect(sessionStateLabel({ kind: "idle" })).toBe("idle");
  expect(sessionStateLabel({ kind: "waiting_for_you" })).toBe("idle");
  expect(sessionStateLabel({ kind: "idle" }, true)).toBe("waiting on you");
  expect(sessionStateLabel({ kind: "error", cause: "failed" })).toBe("failed");
  expect(
    sessionStateLabel({
      kind: "queued",
      queuedCommandId: "pending",
      runningWork: null,
    }),
  ).toBe("idle");
  expect(
    sessionStateLabel({
      kind: "queued",
      queuedCommandId: "pending",
      runningWork: { phase: "thinking" },
    }),
  ).toBe("thinking");
});

// Each row reproduces a label the TUI shows today, from raw facts alone.
const table: readonly (readonly [
  string,
  SessionViewFacts,
  SessionViewState,
])[] = [
  ["nothing has happened", facts(idleFacts), { kind: "idle" }],
  [
    "waiting in the queue",
    facts(queuedFacts("queued-1")),
    { kind: "queued", queuedCommandId: "queued-1", runningWork: null },
  ],
  [
    "cancelling queued work",
    facts({ ...queuedFacts("queued-1"), cancellationRequested: true }),
    { kind: "cancelling" },
  ],
  [
    "cancelling running work",
    facts(runningFacts({ cancellationRequested: true, retry })),
    { kind: "cancelling" },
  ],
  ["running with no output", facts(runningFacts()), { kind: "thinking" }],
  [
    "running with empty progress",
    facts(runningFacts(), [], progress("")),
    { kind: "thinking" },
  ],
  [
    "running with streamed text",
    facts(runningFacts(), [], progress("Hello")),
    { kind: "responding" },
  ],
  [
    "executing",
    facts(runningFacts({ activeTool: "execute" }), [], progress("Hello")),
    { kind: "running_tool", tool: "execute" },
  ],
  [
    "compacting on a threshold",
    facts(runningFacts({ compaction: { trigger: "threshold" } })),
    { kind: "compacting", trigger: "threshold" },
  ],
  [
    "a manual compaction outranks a stale active tool fact",
    facts(
      runningFacts({
        compaction: { trigger: "manual" },
        activeTool: "execute",
      }),
    ),
    { kind: "compacting", trigger: "manual" },
  ],
  [
    "waiting out a retry",
    facts(runningFacts({ retry, activeTool: "execute" })),
    {
      kind: "retrying",
      attempt: 2,
      maxAttempts: 4,
      cause: "503 Service Unavailable",
      nextRetryAt: 13_000,
    },
  ],
  [
    "a retry cause is collapsed and bounded to 160 characters",
    facts(
      runningFacts({
        retry: { ...retry, errorMessage: "  line one\n\n" + "x".repeat(300) },
      }),
    ),
    {
      kind: "retrying",
      attempt: 2,
      maxAttempts: 4,
      cause: ("line one " + "x".repeat(300)).slice(0, 160),
      nextRetryAt: 13_000,
    },
  ],
  [
    "a retry that only names its run is said in plain words",
    facts(
      runningFacts({
        retry: {
          ...retry,
          errorMessage:
            "Model request failed. Retry the request. reason_unavailable: run=mule_run_1; provider=cloudflare-workers-ai; model=@cf/zai-org/glm-5.3",
        },
      }),
    ),
    {
      kind: "retrying",
      attempt: 2,
      maxAttempts: 4,
      cause: "The model request failed.",
      nextRetryAt: 13_000,
    },
  ],
  [
    "a completed run waits for you",
    facts(idleFacts, [terminal("completed", 4)]),
    { kind: "waiting_for_you" },
  ],
  [
    "a cancelled run waits for you",
    facts(idleFacts, [terminal("cancelled", 4)]),
    { kind: "waiting_for_you" },
  ],
  [
    "a failed run shows its cause",
    facts(idleFacts, [terminal("failed", 4, "Model rejected this run")]),
    { kind: "error", cause: "Model rejected this run" },
  ],
  [
    "a failed run without a diagnostic",
    facts(idleFacts, [terminal("failed", 4)]),
    {
      kind: "error",
      cause: "The Agent stopped and gave no reason",
    },
  ],
  [
    "an interrupted run without a diagnostic",
    facts(idleFacts, [terminal("interrupted", 4)]),
    { kind: "error", cause: "Run was interrupted" },
  ],
  [
    "an error cause is collapsed and bounded to 200 characters",
    facts(idleFacts, [
      terminal("failed", 4, "first\n\tsecond   " + "y".repeat(400)),
    ]),
    {
      kind: "error",
      cause: ("first second " + "y".repeat(400)).slice(0, 200),
    },
  ],
  [
    "only the newest terminal counts",
    facts(idleFacts, [
      terminal("completed", 6),
      terminal("failed", 2, "old failure"),
    ]),
    { kind: "waiting_for_you" },
  ],
  [
    "a model choice after a failure acknowledges it",
    facts({ ...idleFacts, lastModelChoiceSequence: 5 }, [
      terminal("failed", 4, "Model rejected this run"),
    ]),
    { kind: "waiting_for_you" },
  ],
  [
    "a model choice before a failure does not acknowledge it",
    facts({ ...idleFacts, lastModelChoiceSequence: 3 }, [
      terminal("failed", 4, "Model rejected this run"),
    ]),
    { kind: "error", cause: "Model rejected this run" },
  ],
  [
    "a model choice with no run leaves the Session idle",
    facts({ ...idleFacts, lastModelChoiceSequence: 3 }),
    { kind: "idle" },
  ],
];

it.each(table)("decides %s", (_name, input, expected) => {
  expect(sessionViewState(input)).toEqual(expected);
});

it("removes terminal programs before preparing a bounded failure diagnostic", () => {
  const view = sessionViewState(
    facts(idleFacts, [
      terminal("failed", 4, "safe\u001b]52;c;Y21k\u0007\u009d\u202e end"),
    ]),
  );
  expect(view).toEqual({ kind: "error", cause: "safe end" });
});

it("derives the coarse composer status from the view state", () => {
  const status = (input: SessionViewFacts) =>
    sessionActivityStatus(sessionViewState(input));
  expect(status(facts(idleFacts))).toBe("idle");
  expect(status(facts(idleFacts, [terminal("failed", 4)]))).toBe("idle");
  expect(status(facts(queuedFacts()))).toBe("queued");
  expect(status(facts(runningFacts()))).toBe("thinking");
  expect(status(facts(runningFacts({ activeTool: "execute" })))).toBe(
    "thinking",
  );
  expect(status(facts(runningFacts(), [], progress("Hi")))).toBe("streaming");
  expect(status(facts(runningFacts({ retry })))).toBe("retrying");
  expect(
    sessionStateLabel(
      sessionViewState(
        facts(
          runningFacts({ retry: { ...retry, errorMessage: heldCreditReason } }),
        ),
      ),
    ),
  ).toBe("waiting for credit");
  const waits = sessionViewState(
    facts(
      runningFacts({
        retry: {
          ...retry,
          errorMessage: heldCreditReason,
          longestWaitMs: 1_680_000,
        },
      }),
    ),
  );
  expect(creditWaitLine(waits, retry.scheduledAt + 59_999)).toBe(
    heldCreditReason,
  );
  expect(creditWaitLine(waits, retry.scheduledAt + 60_000)).toBe(
    "Still waiting for credit that an earlier call holds. This can take up to 28 minutes. Your message is kept.",
  );
  expect(creditWaitLine({ kind: "thinking" }, 0)).toBeUndefined();
  expect(status(facts(runningFacts({ cancellationRequested: true })))).toBe(
    "cancelling",
  );
  expect(
    status(facts(runningFacts({ compaction: { trigger: "overflow" } }))),
  ).toBe("thinking");
});

it("compares view states by what they say", () => {
  expect(
    sameSessionViewState(
      { kind: "queued", queuedCommandId: "a", runningWork: null },
      { kind: "queued", queuedCommandId: "a", runningWork: null },
    ),
  ).toBe(true);
  expect(
    sameSessionViewState(
      { kind: "queued", queuedCommandId: "a", runningWork: null },
      { kind: "queued", queuedCommandId: "b", runningWork: null },
    ),
  ).toBe(false);
  expect(
    sameSessionViewState({ kind: "thinking" }, { kind: "responding" }),
  ).toBe(false);
  expect(
    sameSessionViewState(
      { kind: "compacting", trigger: "manual" },
      { kind: "compacting", trigger: "manual" },
    ),
  ).toBe(true);
  expect(
    sameSessionViewState(
      { kind: "compacting", trigger: "manual" },
      { kind: "compacting", trigger: "threshold" },
    ),
  ).toBe(false);
  expect(
    sameSessionViewState(
      { kind: "error", cause: "a" },
      { kind: "error", cause: "b" },
    ),
  ).toBe(false);
});

it("changes the queued readout when the occupying phase changes", () => {
  const queued = sessionViewState(facts(queuedFacts("next")));
  const behindSession = sessionViewState(
    facts({
      ...queuedFacts("next"),
      queue: {
        state: "queued",
        commandId: "next",
        runningWork: { phase: "thinking" },
      },
    }),
  );
  expect(sameSessionViewState(queued, behindSession)).toBe(false);
  expect(
    sameSessionViewState(behindSession, {
      kind: "queued",
      queuedCommandId: "next",
      runningWork: { phase: "streaming" },
    }),
  ).toBe(false);
  expect(
    sameSessionViewState(behindSession, {
      kind: "queued",
      queuedCommandId: "next",
      runningWork: { phase: "thinking" },
    }),
  ).toBe(true);
  expect(
    sameSessionViewState(behindSession, {
      kind: "queued",
      queuedCommandId: "next",
      runningWork: { phase: "waiting_on_you" },
    }),
  ).toBe(false);
});

it("compares identity-free occupancy phases and vacancy", () => {
  const queued = {
    kind: "queued",
    queuedCommandId: "next",
    runningWork: { phase: "thinking" },
  } satisfies SessionViewState;
  expect(
    sameSessionViewState(queued, {
      ...queued,
      runningWork: { ...queued.runningWork },
    }),
  ).toBe(true);
  expect(
    sameSessionViewState(queued, {
      ...queued,
      runningWork: { phase: "running_tool" },
    }),
  ).toBe(false);
  expect(
    sameSessionViewState(queued, {
      ...queued,
      runningWork: { phase: "cancelling" },
    }),
  ).toBe(false);
  expect(sameSessionViewState(queued, { ...queued, runningWork: null })).toBe(
    false,
  );
  expect(
    sameSessionViewState(queued, {
      ...queued,
      runningWork: { phase: "waiting_on_you" },
    }),
  ).toBe(false);
});

it("says once, with the reference, that a silent failed run gave no cause", () => {
  const view = sessionViewState(facts(idleFacts, [terminal("failed", 4)]));
  if (view.kind !== "error") throw new Error("Expected an error state");
  expect(runStopSentence({ cause: view.cause, reference: "run_1" })).toBe(
    "The Agent stopped and the cause wasn't reported. Try again; if it happens again, write to support@fungi.computer and quote run_1.",
  );
});
