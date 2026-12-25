import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  approvalQueue,
  approvalSettleMs,
  canApprove,
  createApprovalCard,
  emptyApprovalQueue,
  initialApprovalCardState,
  reduceApprovalCard,
  type ApprovalCardAction,
  type ApprovalCardLimits,
  type ApprovalCardState,
  type ApprovalCardStep,
} from "../src/core/approval-card.js";
import type {
  ApprovalAnswerInput,
  ApprovalFacts,
  ApprovalSource,
} from "../src/core/approval-decision.js";
import {
  approvalSource,
  fingerprint,
  request,
  review,
} from "./approval-card.fixture.js";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function card(
  options: Parameters<typeof approvalSource>[1] = {},
  view = request(),
) {
  const owner = approvalSource(view, options);
  const refused = vi.fn<(message: string) => void>();
  const failed = vi.fn();
  const answered = vi.fn();
  const held = createApprovalCard({
    view,
    source: owner.source,
    home: "/home/me",
    columns: 72,
    noteLimit: 20,
    onRefusal: refused,
    onFailure: failed,
    onAnswered: answered,
  });
  held.dispatch({ type: "appear" });
  const settle = () => vi.advanceTimersByTime(approvalSettleMs);
  return { ...owner, held, refused, failed, answered, settle };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

const steps: readonly ApprovalCardStep[] = [
  "review",
  "why-not",
  "rule",
  "sending",
  "over",
];
const everyState = steps.flatMap((step) =>
  [true, false].flatMap((armed) =>
    [true, false].flatMap((whole) =>
      [true, false].map((details): ApprovalCardState => ({
        ...initialApprovalCardState,
        step,
        armed,
        whole,
        details,
      })),
    ),
  ),
);
const everyLimit = [true, false].flatMap((showable) =>
  [true, false].flatMap((long) =>
    ([undefined, "always-allow", "family"] as const).map(
      (rule): ApprovalCardLimits => ({ showable, long, rule, noteLimit: 20 }),
    ),
  ),
);

it("no action but Approve and the confirmed rule can send a yes, in any state", () => {
  const others: readonly ApprovalCardAction[] = [
    { type: "appear" },
    { type: "settled" },
    { type: "deny" },
    { type: "note", text: "approve" },
    { type: "back" },
    { type: "details" },
    { type: "show-all" },
    { type: "rule" },
    { type: "expired" },
    { type: "returned", ruleOn: true },
  ];
  for (const state of everyState)
    for (const limits of everyLimit) {
      for (const action of others) {
        const { effect } = reduceApprovalCard(state, action, limits);
        expect(
          effect === undefined ||
            (effect.type === "answer" && effect.decision === "deny"),
        ).toBe(true);
      }
      expect(
        reduceApprovalCard(state, { type: "approve" }, limits).effect !==
          undefined,
      ).toBe(canApprove(state, limits));
      const confirmed = reduceApprovalCard(
        state,
        { type: "confirm-rule" },
        limits,
      ).effect;
      if (confirmed !== undefined)
        expect([state.step, state.armed, limits.showable]).toEqual([
          "rule",
          true,
          true,
        ]);
    }
});

it("approve needs the half second and an open choice, never the whole content", () => {
  const ready = { ...initialApprovalCardState, armed: true };
  const limits = {
    showable: true,
    long: false,
    rule: undefined,
    noteLimit: 1,
  } as const;
  expect(canApprove(ready, limits)).toBe(true);
  expect(canApprove(initialApprovalCardState, limits)).toBe(false);
  expect(canApprove(ready, { ...limits, long: true })).toBe(true);
  expect(canApprove(ready, { ...limits, showable: false })).toBe(false);
  for (const step of steps.slice(1))
    expect(canApprove({ ...ready, step }, limits)).toBe(false);
});

it("Approve does nothing in the first half second; two fast presses send one answer", async () => {
  const { held, sent, settle, answered } = card();
  held.dispatch({ type: "approve" });
  vi.advanceTimersByTime(approvalSettleMs - 1);
  held.dispatch({ type: "approve" });
  expect(sent).toEqual([]);
  vi.advanceTimersByTime(1);
  held.dispatch({ type: "approve" });
  held.dispatch({ type: "approve" });
  await flush();
  settle();
  held.dispatch({ type: "approve" });
  expect(sent).toEqual([
    {
      recordId: "record-1",
      decision: "approve",
      expectedRevision: 7,
      fingerprint,
    },
  ]);
  expect(answered).toHaveBeenCalledOnce();
});

it("a window that comes back to the front starts the half second again", () => {
  const { held, sent, settle } = card();
  settle();
  held.dispatch({ type: "appear" });
  held.dispatch({ type: "approve" });
  expect(sent).toEqual([]);
});

it("Deny works at once: it asks why, and sends the reason or none", async () => {
  const noted = card();
  noted.held.dispatch({ type: "deny" });
  expect(noted.sent).toEqual([]);
  expect(noted.held.snapshot().canApprove).toBe(false);
  noted.held.dispatch({ type: "note", text: "  Use the sandbox, not this " });
  noted.held.dispatch({ type: "deny" });
  await flush();
  expect(noted.sent).toMatchObject([
    { decision: "deny", denialNote: "Use the sandbox, n" },
  ]);
  const empty = card();
  empty.held.dispatch({ type: "deny" });
  empty.held.dispatch({ type: "deny" });
  await flush();
  expect(empty.sent[0]).not.toHaveProperty("denialNote");
});

it("an answer to an older request reads the current one, and one press then approves it", async () => {
  const view = request();
  const next = request({ revision: 8 });
  const answers: ApprovalAnswerInput[] = [];
  const owner = approvalSource(view);
  const source: ApprovalSource = {
    ...owner.source,
    answer: (input) => {
      answers.push(input);
      return Promise.resolve(
        input.expectedRevision === 8
          ? { kind: "answered" }
          : { kind: "refused", reason: "stale-revision" },
      );
    },
    reread: () => {
      owner.publish(next);
      return Promise.resolve();
    },
  };
  const press = async (shown: ApprovalFacts) => {
    const refused = vi.fn<(message: string) => void>();
    const answered = vi.fn();
    const held = createApprovalCard({
      view: shown,
      source,
      home: "/home/me",
      columns: 72,
      noteLimit: 20,
      onRefusal: refused,
      onFailure: vi.fn(),
      onAnswered: answered,
    });
    held.dispatch({ type: "appear" });
    vi.advanceTimersByTime(approvalSettleMs);
    held.dispatch({ type: "approve" });
    await flush();
    held.dispose();
    return { refused, answered };
  };
  const stale = await press(view);
  expect(stale.refused).toHaveBeenCalledWith(
    "This request changed while it was open. Nothing ran. Check it and press again.",
  );
  const current = source.snapshot();
  expect(current?.record.revision).toBe(8);
  if (current === undefined) return;
  const again = await press(current);
  expect(again.answered).toHaveBeenCalledOnce();
  expect(answers.map((answer) => answer.expectedRevision)).toEqual([7, 8]);
});

it("a changed request is never answered from the old card", async () => {
  for (const next of [
    request({ revision: 8 }),
    request({ fingerprint: "0".repeat(64) }),
    undefined,
  ]) {
    const { held, sent, settle, publish, refused } = card();
    settle();
    publish(next);
    held.dispatch({ type: "approve" });
    await flush();
    expect(sent).toEqual([]);
    expect(refused).toHaveBeenCalledOnce();
  }
});

it("a refusal and a lost answer reach the person in words, and the card waits again", async () => {
  const stale = card({
    answer: () =>
      Promise.resolve({ kind: "refused", reason: "stale-revision" }),
  });
  stale.settle();
  stale.held.dispatch({ type: "approve" });
  await flush();
  expect(stale.refused.mock.calls[0]?.[0]).toContain("press again");
  expect(stale.held.snapshot()).toMatchObject({
    state: { step: "review" },
    canApprove: false,
  });
  const lost = card({ answer: () => Promise.reject(new Error("gone")) });
  lost.settle();
  lost.held.dispatch({ type: "approve" });
  await flush();
  expect(lost.failed).toHaveBeenCalledOnce();
  expect(lost.refused).toHaveBeenCalledWith(
    "Couldn't send your answer. It may not have been recorded.",
  );
});

it("long content is cut, and one press approves it, shown whole or not", () => {
  const command = Array.from({ length: 12 }, (_, at) => `step ${String(at)}`);
  const long = { review: { ...review, command: command.join("\n") } };
  for (const whole of [false, true]) {
    const { held, sent, settle } = card(long);
    expect(held.snapshot().hiddenLines).toBe(12);
    expect(held.snapshot().content[0]?.value.split("\n")).toHaveLength(5);
    settle();
    if (whole) {
      held.dispatch({ type: "show-all" });
      expect(held.snapshot().content[0]?.value).toBe(command.join("\n"));
    }
    expect(held.snapshot().canApprove).toBe(true);
    held.dispatch({ type: "approve" });
    expect(sent).toMatchObject([{ decision: "approve" }]);
  }
  // A narrower window counts the lines it draws.
  const narrow = card({ review: { ...review, command: "x".repeat(300) } });
  expect(narrow.held.snapshot().hiddenLines).toBeUndefined();
  narrow.held.resize(20);
  expect(narrow.held.snapshot().hiddenLines).toBe(15);
});

it("Always allow is a second step behind Details, and only its own button gives it", async () => {
  const { held, sent, settle } = card({ review });
  held.dispatch({ type: "rule" });
  expect(held.snapshot().state.step).toBe("review");
  held.dispatch({ type: "details" });
  held.dispatch({ type: "rule" });
  held.dispatch({ type: "confirm-rule" });
  settle();
  held.dispatch({ type: "approve" });
  held.dispatch({ type: "back" });
  settle();
  expect(sent).toEqual([]);
  held.dispatch({ type: "rule" });
  settle();
  held.dispatch({ type: "confirm-rule" });
  await flush();
  expect(sent.map(({ decision }) => decision)).toEqual(["always-allow"]);
});

it("a family rule turns on and leaves this request waiting for its own answer", async () => {
  const enable = vi.fn(() => Promise.resolve(true));
  const family: ApprovalSource["family"] = {
    copy: {
      label: "Always allow…",
      title: "Always allow Notes to make changes?",
      body: "All Notes requests that make changes will run without asking.",
      facts: [],
      confirm: "Always allow",
    },
    enable,
  };
  const { held, sent, settle } = card({ family });
  held.dispatch({ type: "details" });
  held.dispatch({ type: "rule" });
  settle();
  held.dispatch({ type: "confirm-rule" });
  await flush();
  expect(enable).toHaveBeenCalledOnce();
  expect(sent).toEqual([]);
  expect(held.snapshot().state).toMatchObject({ step: "review", ruleOn: true });
  held.dispatch({ type: "rule" });
  expect(held.snapshot().state.step).toBe("review");
});

it("a request that lapses on screen says so and can no longer be answered", () => {
  const { held, sent } = card({}, request({ expiresAt: Date.now() + 1_000 }));
  vi.advanceTimersByTime(1_000);
  expect(held.snapshot().state.step).toBe("over");
  held.dispatch({ type: "approve" });
  held.dispatch({ type: "deny" });
  held.dispatch({ type: "appear" });
  expect(sent).toEqual([]);
  expect(held.snapshot().state.step).toBe("over");
});

it("a request that lapses while its answer is on its way never says nothing ran", async () => {
  const over = async (
    answer: () => Promise<{ kind: string; reason?: string }>,
  ) => {
    const { held, settle, answered } = card(
      {
        answer: async () => {
          await new Promise((resolve) => setTimeout(resolve, 2_000));
          return answer();
        },
      },
      request({ expiresAt: Date.now() + 1_000 }),
    );
    settle();
    held.dispatch({ type: "approve" });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(held.snapshot().state.step).toBe("sending");
    await vi.advanceTimersByTimeAsync(2_000);
    return { step: held.snapshot().state.step, answered };
  };
  const taken = await over(() => Promise.resolve({ kind: "answered" }));
  expect(taken.step).toBe("sending");
  expect(taken.answered).toHaveBeenCalledOnce();
  // The owner says it expired, so nothing ran; a lost answer says neither.
  expect(
    (await over(() => Promise.resolve({ kind: "refused", reason: "expired" })))
      .step,
  ).toBe("over");
  expect((await over(() => Promise.reject(new Error("gone")))).step).toBe(
    "review",
  );
});

it("the oldest request is first, a new one only changes the number, and the next one follows an answer", () => {
  const at = (recordId: string, requestedAt: number) =>
    card({}, request({ recordId, requestedAt })).held;
  const [first, second, late] = [at("a", 2), at("b", 3), at("c", 1)];
  let queue = approvalQueue([second, first], emptyApprovalQueue);
  expect([queue.current?.recordId, queue.position]).toEqual(["a", 1]);
  queue = approvalQueue([second, first, late], queue);
  expect([queue.current?.recordId, queue.position]).toEqual(["a", 2]);
  queue = approvalQueue([second, late], queue);
  expect(queue.current?.recordId).toBe("b");
  expect(approvalQueue([], queue)).toEqual(emptyApprovalQueue);
});

it("a request too long for the card says its size and is approved in one press", () => {
  const { held, sent, settle } = card({
    review: { ...review, command: "x".repeat(300_000) },
  });
  expect(held.snapshot().copy.beginning).toContain("too long to show here");
  settle();
  held.dispatch({ type: "approve" });
  expect(sent).toMatchObject([{ decision: "approve" }]);
});

it.each(["approve", "deny"] as const)(
  "sends no fingerprint to a host that gave none: %s",
  async (decision) => {
    const { inputJson, canAnswer, record } = request();
    const h = card({}, { inputJson, canAnswer, record });
    h.settle();
    h.held.dispatch({ type: decision });
    if (decision === "deny") h.held.dispatch({ type: "deny" });
    await flush();
    expect(h.sent).toEqual([
      { recordId: "record-1", decision, expectedRevision: 7 },
    ]);
  },
);
