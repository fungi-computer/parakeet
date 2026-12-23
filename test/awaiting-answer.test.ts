import { parsePrompt } from "@fungi.computer/whistle/wire";
import { createWhistleInteractionHost } from "@fungi.computer/whistle/interaction";
import { describe, expect, it } from "vitest";

import {
  awaitingQueue,
  decisionView,
  DecisionDraft,
  decisionViewText,
  initialDecisionState,
  unselectedDecisionState,
  reduceDecision,
  type AwaitingItem,
  type DecisionIntent,
  type DecisionPrompt,
  type DecisionState,
} from "../src/core/awaiting-answer.js";

function prompt(multiple = false): DecisionPrompt {
  const parsed = parsePrompt({
    type: "decision",
    message: "Which store?",
    summary: "Notes must survive a restart.",
    options: [
      { value: "sqlite", label: "SQLite", description: "One file." },
      { value: "pg", label: "PostgreSQL" },
      { value: "none", label: "Neither" },
    ],
    other: { label: "Other…", placeholder: "Write your own", maxLength: 40 },
    multiple,
  });
  if (parsed.type !== "decision") throw new Error("expected a decision");
  return parsed;
}

function run(
  intents: readonly DecisionIntent[],
  decision = prompt(),
  from: DecisionState = initialDecisionState(),
) {
  let state = from;
  const effects: unknown[] = [];
  for (const intent of intents) {
    const outcome = reduceDecision(state, intent, decision);
    state = outcome.state;
    if (outcome.effect !== undefined) effects.push(outcome.effect);
  }
  return { state, effects };
}

const item = (key: string, arrivedAt: number): AwaitingItem => ({
  key,
  kind: "question",
  arrivedAt,
  host: createWhistleInteractionHost({ title: key }),
});

describe("a pending approval's retained choice", () => {
  const approval: DecisionPrompt = {
    type: "decision",
    message: "Allow Tourtois to add a widget to your dashboard?",
    options: [
      { value: "approve", label: "Approve once" },
      { value: "family", label: "Always allow Tourtois to make changes" },
      { value: "deny", label: "Deny" },
    ],
    other: { label: "Deny and say why…", blank: "deny", maxLength: 512 },
  };
  const withoutFamily = {
    ...approval,
    options: approval.options.filter((option) => option.value !== "family"),
  };
  const context = { kind: "approval" as const, position: 1, total: 1 };

  it("never recommends or preselects an approval, while questions retain their recommendation", () => {
    const state = new DecisionDraft().restore(approval);
    const view = decisionView(state, approval, context);
    expect(
      view.rows.every(
        (row) => !row.recommended && !row.highlighted && !row.toggled,
      ),
    ).toBe(true);
    expect(view.rows.map((row) => row.text)).toEqual([
      "1. Approve once",
      "2. Always allow Tourtois to make changes",
      "3. Deny",
      "4. Deny and say why…",
    ]);
    expect(view.canSend).toBe(false);
    expect(run([{ type: "enter" }], approval, state).effects).toEqual([]);
    const question = decisionView(state, approval, {
      ...context,
      kind: "question",
    });
    expect(question.rows[0]).toMatchObject({
      recommended: true,
      caption: "Approve once (recommended)",
    });
  });

  it("keeps Deny by value when policy options move and does not replay a sending state", () => {
    const sent = run(
      [{ type: "pick", number: 3 }, { type: "enter" }],
      approval,
    ).state;
    const draft = new DecisionDraft();
    draft.remember(sent, approval);
    const restored = draft.restore(withoutFamily);
    expect(restored.phase).toBe("choose");
    expect(run([{ type: "enter" }], withoutFamily, restored).effects).toEqual([
      { type: "answer", selected: ["deny"] },
    ]);
  });

  it("opens an approval with nothing selected and Enter inert when nothing is remembered", () => {
    const draft = new DecisionDraft();
    for (let drawn = 0; drawn < 2; drawn += 1) {
      const state = draft.restore(approval);
      expect(state.highlight).toBe(-1);
      expect(decisionView(state, approval, context).canSend).toBe(false);
      expect(run([{ type: "enter" }], approval, state).effects).toEqual([]);
    }
  });

  it("blocks a removed choice, including keyboard Enter, until the person chooses again", () => {
    const picked = run([{ type: "pick", number: 2 }], approval).state;
    const draft = new DecisionDraft();
    draft.remember(picked, approval);
    const restored = draft.restore(withoutFamily);
    expect(decisionView(restored, withoutFamily, context).canSend).toBe(false);
    expect(run([{ type: "enter" }], withoutFamily, restored).effects).toEqual(
      [],
    );
    expect(
      run(
        [{ type: "pick", number: 2 }, { type: "enter" }],
        withoutFamily,
        restored,
      ).effects,
    ).toEqual([{ type: "answer", selected: ["deny"] }]);
  });

  it("does not reuse a family confirmation as the reconstructed main approval", () => {
    const confirmation: DecisionPrompt = {
      type: "decision",
      message: "Always allow Tourtois to make changes?",
      options: [
        { value: "back", label: "Back" },
        { value: "family", label: "Always allow Tourtois to make changes" },
      ],
      escape: "back",
    };
    const picked = run([{ type: "pick", number: 2 }], confirmation).state;
    const draft = new DecisionDraft();
    draft.remember(picked, confirmation);
    const restored = draft.restore(approval);
    expect(decisionView(restored, approval, context).canSend).toBe(false);
    expect(run([{ type: "enter" }], approval, restored).effects).toEqual([]);
  });
});

describe("the decision reducer", () => {
  it("Esc from options is Later and emits no answer", () => {
    const { state, effects } = run([
      { type: "move", delta: 1 },
      { type: "escape" },
    ]);
    expect(effects).toEqual([{ type: "later" }]);
    expect(state.phase).toBe("choose");
    expect(state.highlight).toBe(-1);
  });

  it("Esc from the Other line returns to the options and keeps the text", () => {
    const { state, effects } = run([
      { type: "type", text: "MySQL" },
      { type: "escape" },
    ]);
    expect(effects).toEqual([{ type: "back" }]);
    expect(state).toMatchObject({
      phase: "choose",
      highlight: -1,
      other: "MySQL",
    });
  });

  it("number keys move highlight only", () => {
    const { state, effects } = run([
      { type: "pick", number: 2 },
      { type: "pick", number: 9 },
    ]);
    expect(effects).toEqual([]);
    expect(state).toMatchObject({ highlight: 1, phase: "choose" });
    expect(run([{ type: "pick", number: 4 }]).state.phase).toBe("other");
  });

  it("Enter answers the highlighted option once and then waits", () => {
    const { state, effects } = run([
      { type: "pick", number: 2 },
      { type: "enter" },
      { type: "enter" },
      { type: "move", delta: 1 },
    ]);
    expect(effects).toEqual([{ type: "answer", selected: ["pg"] }]);
    expect(state.phase).toBe("sending");
  });

  it("the Other line answers with its text and a blank line only waits for text", () => {
    expect(run([{ type: "pick", number: 4 }, { type: "enter" }])).toMatchObject(
      {
        effects: [],
        state: { phase: "other" },
      },
    );
    expect(
      run([{ type: "type", text: "  MySQL  " }, { type: "enter" }]).effects,
    ).toEqual([{ type: "answer", selected: [], text: "MySQL" }]);
  });

  it("multiple needs one pick or Other text", () => {
    const decision = prompt(true);
    expect(run([{ type: "enter" }], decision).effects).toEqual([]);
    expect(
      run(
        [
          { type: "toggle" },
          { type: "move", delta: 1 },
          { type: "move", delta: 1 },
          { type: "toggle" },
          { type: "enter" },
        ],
        decision,
      ).effects,
    ).toEqual([{ type: "answer", selected: ["sqlite", "none"] }]);
    expect(
      run([{ type: "type", text: "Redis" }, { type: "enter" }], decision)
        .effects,
    ).toEqual([{ type: "answer", selected: [], text: "Redis" }]);
    const toggled = run([{ type: "toggle" }, { type: "toggle" }], decision);
    expect(toggled.state.toggled.size).toBe(0);
    expect(run([{ type: "toggle" }]).state.toggled.size).toBe(0);
  });

  it("a refusal keeps the choice and clears on the next move", () => {
    const refused = run([
      { type: "enter" },
      { type: "refused", message: "That request expired." },
    ]);
    expect(refused.state).toMatchObject({
      phase: "refused",
      refusal: "That request expired.",
    });
    expect(
      decisionView(refused.state, prompt(), {
        kind: "question",
        position: 1,
        total: 1,
      }).status,
    ).toEqual({ tone: "error", text: "That request expired." });
    expect(
      reduceDecision(refused.state, { type: "move", delta: 1 }, prompt()).state,
    ).toMatchObject({ phase: "choose", refusal: undefined });
  });
});

describe("the decision view", () => {
  it("marks the first option recommended and counts a queue", () => {
    const view = decisionView(initialDecisionState(), prompt(), {
      kind: "question",
      position: 2,
      total: 3,
    });
    expect(view.label).toBe("Agent question 2 of 3");
    expect(decisionViewText(view)).toEqual([
      "Which store?",
      "2 of 3",
      "Notes must survive a restart.",
      "1. SQLite (recommended)",
      "2. PostgreSQL",
      "3. Neither",
      "4. Other…",
    ]);
    expect(view.hints.at(-1)).toMatchObject({ keys: "Esc", label: "later" });
  });

  it("draws toggles for a multiple decision and names Esc as back on the Other line", () => {
    const decision = prompt(true);
    const { state } = run(
      [{ type: "toggle" }, { type: "type", text: "Redis" }],
      decision,
    );
    const view = decisionView(state, decision, {
      kind: "question",
      position: 1,
      total: 1,
    });
    expect(view.counter).toBeUndefined();
    expect(view.rows.map((row) => row.text)).toEqual([
      "[x] SQLite (recommended)",
      "[ ] PostgreSQL",
      "[ ] Neither",
      "[x] Other…",
    ]);
    expect(view.hints.at(-1)).toMatchObject({ keys: "Esc", label: "back" });
  });
});

describe("the awaiting queue", () => {
  it("keeps arrival order and counts postponed items", () => {
    const items = [item("b", 2), item("a", 1), item("c", 3)];
    expect(awaitingQueue(items, new Set()).current?.key).toBe("a");
    const queue = awaitingQueue(items, new Set(["a"]));
    expect(queue).toMatchObject({ position: 2, total: 3 });
    expect(queue.current?.key).toBe("b");
    expect(
      awaitingQueue(items, new Set(["a", "b", "c"])).current,
    ).toBeUndefined();
    expect(awaitingQueue([], new Set())).toMatchObject({
      position: 0,
      total: 0,
    });
  });
});

describe("approval decisions", () => {
  const approval = (): DecisionPrompt => {
    const parsed = parsePrompt({
      type: "decision",
      message: "Allow `git add`?",
      options: [
        { value: "approve", label: "Approve once" },
        { value: "deny", label: "Deny" },
      ],
      other: {
        label: "Deny and say why…",
        maxLength: 40,
        blank: "deny",
      },
    });
    if (parsed.type !== "decision") throw new Error("expected a decision");
    return parsed;
  };
  const confirm = (): DecisionPrompt => {
    const parsed = parsePrompt({
      type: "decision",
      message: "Always allow?",
      options: [
        { value: "back", label: "Back" },
        { value: "go", label: "Go" },
      ],
      escape: "back",
    });
    if (parsed.type !== "decision") throw new Error("expected a decision");
    return parsed;
  };

  it("Enter on a blank Other line answers its blank option; typed text still wins", () => {
    expect(
      run([{ type: "pick", number: 3 }, { type: "enter" }], approval()).effects,
    ).toEqual([{ type: "answer", selected: ["deny"] }]);
    expect(
      run(
        [{ type: "type", text: "Use the sandbox" }, { type: "enter" }],
        approval(),
      ).effects,
    ).toEqual([{ type: "answer", selected: [], text: "Use the sandbox" }]);
  });

  it("a blank Other line names what Enter will do", () => {
    const { state } = run([{ type: "pick", number: 3 }], approval());
    const view = decisionView(state, approval(), {
      kind: "approval",
      position: 1,
      total: 1,
    });
    expect(view.hints.find((hint) => hint.keys === "Enter")?.label).toBe(
      "deny",
    );
    expect(view.canSend).toBe(true);
  });

  it("Esc answers a confirmation's own escape option instead of postponing", () => {
    const { effects, state } = run([{ type: "escape" }], confirm());
    expect(effects).toEqual([{ type: "answer", selected: ["back"] }]);
    expect(state.phase).toBe("sending");
    const view = decisionView(initialDecisionState(), confirm(), {
      kind: "approval",
      position: 1,
      total: 1,
    });
    expect(view.rows.map((row) => row.kind)).toEqual(["option", "option"]);
    expect(view.other).toBeUndefined();
    expect(view.hints.at(-1)).toMatchObject({ keys: "Esc", label: "back" });
  });

  it("with no Other row there is nothing to type into or land on", () => {
    expect(run([{ type: "type", text: "x" }], confirm()).state.other).toBe("");
    expect(
      run(
        [
          { type: "move", delta: 1 },
          { type: "move", delta: 1 },
        ],
        confirm(),
      ).state.highlight,
    ).toBe(0);
  });
});

describe("approval safety after backing out", () => {
  const approval: DecisionPrompt = {
    type: "decision",
    message: "Approve this change?",
    options: [
      { value: "approve", label: "Approve once" },
      { value: "deny", label: "Deny" },
    ],
    other: { label: "Deny and say why…", maxLength: 512, blank: "deny" },
  };
  const context = { kind: "approval" as const, position: 1, total: 1 };
  it("Esc after a typed denial cannot turn Enter into approval", () => {
    const result = run(
      [
        { type: "type", text: "Use the sandbox" },
        { type: "escape" },
        { type: "enter" },
      ],
      approval,
      unselectedDecisionState(),
    );
    expect(result.effects).toEqual([{ type: "back" }]);
    expect(result.state.highlight).toBe(-1);
    expect(result.state.other).toBe("Use the sandbox");
    expect(decisionView(result.state, approval, context).canSend).toBe(false);
    const picked = run(
      [{ type: "pick", number: 2 }, { type: "enter" }],
      approval,
      result.state,
    );
    expect(picked.effects).toEqual([{ type: "answer", selected: ["deny"] }]);
  });
  it("Esc from Details clears the prior choice before Enter", () => {
    const result = run(
      [
        { type: "pick", number: 1 },
        { type: "details" },
        { type: "escape" },
        { type: "enter" },
      ],
      approval,
      unselectedDecisionState(),
    );
    expect(result.effects).toEqual([]);
    expect(result.state.highlight).toBe(-1);
    expect(decisionView(result.state, approval, context).canSend).toBe(false);
  });
  it("a cleared draft cannot restore an old choice on reconnection", () => {
    const typed = run(
      [{ type: "type", text: "Use the sandbox" }],
      approval,
      unselectedDecisionState(),
    ).state;
    const draft = new DecisionDraft();
    draft.remember(typed, approval);
    draft.remember({ ...typed, phase: "choose", highlight: -1 }, approval);
    const restored = draft.restore(approval);
    expect(restored.highlight).toBe(-1);
    expect(restored.other).toBe("Use the sandbox");
    expect(decisionView(restored, approval, context).canSend).toBe(false);
    expect(run([{ type: "enter" }], approval, restored).effects).toEqual([]);
  });
  it("an approval-backed Agent question never recommends its write", () => {
    const view = decisionView(
      unselectedDecisionState(),
      { ...approval, submitOnSelect: true },
      { ...context, kind: "question" },
    );
    expect(
      view.rows.every(
        (row) => !row.recommended && !row.caption.includes("(recommended)"),
      ),
    ).toBe(true);
    const ordinary = decisionView(unselectedDecisionState(), prompt(), {
      ...context,
      kind: "question",
    });
    expect(ordinary.rows[0]?.caption).toBe("SQLite (recommended)");
  });
});
