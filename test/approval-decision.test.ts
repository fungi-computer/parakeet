import { createHash } from "node:crypto";
import { WhistlePromptSchema } from "@fungi.computer/whistle/wire";
import type {
  WhistleDecisionAnswer,
  WhistlePrompt,
} from "@fungi.computer/whistle";
import { createWhistleInteractionHost } from "@fungi.computer/whistle/interaction";
import { expect, it, vi } from "vitest";

import {
  approvalCardCopy,
  approvalRefusal,
  askApproval,
  type ApprovalAnswerInput,
  type ApprovalFacts,
  type ApprovalSource,
} from "../src/core/approval-decision.js";

const view: ApprovalFacts = {
  inputJson: "{}",
  record: {
    recordId: "record-1",
    revision: 7,
    requester: {
      displayName: "Research Agent",
      agentId: "agent-1",
      sessionId: "session-1",
      principalId: "principal-1",
    },
    module: "linear",
    operation: "create_issue",
    access: "external",
    description: {
      subject: { displayName: "Notes", operationLabel: "Save a note" },
      inputBytes: 10,
      inputSha256: "0123456789abcdef".repeat(4),
    },
    reversibility: "irreversible-external",
    expiresAt: 10_000,
  },
  canAnswer: true,
};

/** An interaction whose person gives the scripted answers, in order. */
function person(answers: WhistleDecisionAnswer[]) {
  const asked: WhistlePrompt[] = [];
  const host = createWhistleInteractionHost({ title: "Approval" });
  const session = host.begin();
  host.subscribe(() => {
    const pending = host.snapshot().prompt;
    if (pending === undefined) return;
    asked.push(pending.request);
    const next = answers.shift();
    if (next === undefined) throw new Error("Unexpected prompt");
    queueMicrotask(() => host.answer(pending.sequence, next));
  });
  return { interaction: session.interaction, asked };
}

function source(
  overrides: Partial<ApprovalSource> = {},
): ApprovalSource & { sent: ApprovalAnswerInput[] } {
  const sent: ApprovalAnswerInput[] = [];
  return {
    snapshot: () => view,
    subscribe: () => () => undefined,
    answer: (input) => {
      sent.push(input);
      return Promise.resolve({ kind: "answered" });
    },
    ...overrides,
    sent,
  };
}

const options = {
  home: "/home/me",
  width: 80,
  now: 0,
  noteLimit: 512,
  stillCurrent: () => true,
  onFailure: () => undefined,
};

it("a connected tool is asked as Approve once, Deny and a Deny-and-say-why line", async () => {
  const { interaction, asked } = person([{ selected: ["approve"] }]);
  const owner = source();
  expect(
    await askApproval(interaction, { ...options, view, source: owner }),
  ).toEqual({
    kind: "answered",
  });
  expect(asked[0]).toMatchObject({
    type: "decision",
    message: "Allow Notes to save a note?",
    options: [
      { value: "approve", label: "Approve once" },
      { value: "deny", label: "Deny" },
    ],
    other: { label: "Deny and say why…", blank: "deny" },
  });
  expect(owner.sent).toEqual([
    { recordId: "record-1", decision: "approve", expectedRevision: 7 },
  ]);
});

it("says in plain words what the Agent wants, not that it uses a connected tool", () => {
  const write = {
    ...view,
    record: { ...view.record, access: "write" as const },
  };
  expect(approvalCardCopy(write, undefined, options).content.summary).toBe(
    "Research Agent wants to make a change in Notes. The Agent continues after you answer.",
  );
  expect(approvalCardCopy(view, undefined, options).content.summary).toBe(
    "Research Agent wants to act outside Fungi through Notes. The Agent continues after you answer.",
  );
  const unlabelled = {
    ...view,
    record: {
      ...view.record,
      description: { inputBytes: 10, inputSha256: "a".repeat(64) },
    },
  };
  expect(approvalCardCopy(unlabelled, undefined, options).content.summary).toBe(
    "Research Agent wants to use a connected tool. The Agent continues after you answer.",
  );
});

it("asks for an App method whose catalog label would not fit a sixty-character title", async () => {
  // Tourtois' real layout.place label: "Allow Tourtois to place an available
  // widget with compare-and-set?" is 65 characters, which a prompt refuses.
  const long = {
    ...view,
    record: {
      ...view.record,
      module: "attachment_4d3nadxmrztsaekqm3do2",
      operation: "layout.place",
      access: "write" as const,
      reversibility: "reversible" as const,
      description: {
        subject: {
          displayName: "Tourtois",
          operationLabel: "Place an available widget with compare-and-set.",
        },
        inputBytes: 10,
        inputSha256: "0123456789abcdef".repeat(4),
      },
    },
  };
  const card = approvalCardCopy(long, undefined, options);
  expect(card.content.title.length).toBeLessThanOrEqual(60);
  expect(card.content.title).toContain("Tourtois");
  // The whole action is still on the card, as a fact the person can read.
  expect(card.content.facts).toContainEqual({
    label: "What",
    value: "Place an available widget with compare-and-set.",
  });
  const { interaction, asked } = person([{ selected: ["approve"] }]);
  expect(
    await askApproval(interaction, {
      ...options,
      view: long,
      source: source(),
    }),
  ).toEqual({ kind: "answered" });
  expect(asked).toHaveLength(1);
});

it("keeps the title within sixty characters for a long App name or identifier", () => {
  const named = {
    ...view,
    record: {
      ...view.record,
      description: {
        subject: {
          displayName: "A".repeat(80),
          operationLabel: "Save a note",
        },
        inputBytes: 10,
        inputSha256: "0123456789abcdef".repeat(4),
      },
    },
  };
  expect(
    approvalCardCopy(named, undefined, options).content.title.length,
  ).toBeLessThanOrEqual(60);
  const unlabelled = {
    ...view,
    record: {
      ...view.record,
      module: "m".repeat(70),
      description: { inputBytes: 10, inputSha256: "a".repeat(64) },
    },
  };
  expect(
    approvalCardCopy(unlabelled, undefined, options).content.title.length,
  ).toBeLessThanOrEqual(60);
});

it("a prompt that cannot be shown denies the request, tells the person once, and names why", async () => {
  const { interaction } = person([]);
  const refusing = {
    ...interaction,
    prompt: () => Promise.reject(new Error("title too long")),
  };
  const owner = source();
  const shown: unknown[] = [];
  const outcome = await askApproval(refusing, {
    ...options,
    view,
    source: owner,
    onUnshowable: (message) => {
      shown.push(message);
    },
  });
  expect(outcome).toMatchObject({ kind: "refused" });
  // The Agent's call ends now with a named reason, not at its deadline.
  expect(owner.sent).toHaveLength(1);
  expect(owner.sent[0]).toMatchObject({
    recordId: "record-1",
    decision: "deny",
    expectedRevision: 7,
  });
  expect(owner.sent[0]?.denialNote).toContain("could not be shown");
  expect(shown).toHaveLength(1);
  expect(shown[0]).toContain("Nothing ran");
  expect(shown[0]).toContain("Couldn't show this request, so it was denied");
});

const LONG = "x".repeat(70);

it("a family label over sixty characters still shows its confirmation and never denies", async () => {
  const enable = vi.fn(() => Promise.resolve(true));
  const owner = source({
    family: { label: `Always allow ${LONG} to make changes`, enable },
  });
  const { interaction, asked } = person([
    { selected: ["family"] },
    { selected: ["family"] },
    { selected: ["approve"] },
  ]);
  expect(
    await askApproval(interaction, { ...options, view, source: owner }),
  ).toEqual({ kind: "answered" });
  expect(enable).toHaveBeenCalledOnce();
  for (const prompt of asked)
    expect(
      prompt.type === "decision" ? prompt.message.length : 0,
    ).toBeLessThanOrEqual(60);
  expect(owner.sent.map(({ decision }) => decision)).toEqual(["approve"]);
});

it("an Always prefix over sixty characters still shows its confirmation and never denies", async () => {
  const review = {
    form: "direct" as const,
    kind: "exec" as const,
    command: "git add hello.js",
    cwd: "/home/me/garden",
    justification: "Stage changes",
    prefix: ["git", LONG],
  };
  const { interaction, asked } = person([
    { selected: ["always"] },
    { selected: ["always-allow"] },
  ]);
  const owner = source({ review });
  await askApproval(interaction, { ...options, view, source: owner });
  expect(asked).toHaveLength(2);
  for (const prompt of asked)
    expect(
      prompt.type === "decision" ? prompt.message.length : 0,
    ).toBeLessThanOrEqual(60);
  // A standing rule shows exactly what it allows, even when the title cannot.
  const confirmation = asked[1];
  expect(
    confirmation?.type === "decision" ? confirmation.facts : undefined,
  ).toContainEqual({ label: "Command prefix", value: `git ${LONG}` });
  expect(owner.sent.map(({ decision }) => decision)).toEqual(["always-allow"]);
});

it("an escape command over sixty characters still shows its card and never denies", async () => {
  const review = {
    form: "direct" as const,
    kind: "exec" as const,
    command: `git commit -m ${LONG}`,
    cwd: "/home/me/garden",
    justification: "Stage changes",
  };
  const { interaction, asked } = person([{ selected: ["approve"] }]);
  const owner = source({ review });
  await askApproval(interaction, { ...options, view, source: owner });
  expect(asked).toHaveLength(1);
  expect(
    asked[0]?.type === "decision" ? asked[0].message.length : 0,
  ).toBeLessThanOrEqual(60);
  expect(owner.sent.map(({ decision }) => decision)).toEqual(["approve"]);
});

it("a confirmation that cannot be shown is reported once and the main question comes back without it", async () => {
  const { interaction } = person([
    { selected: ["always"] },
    { selected: ["approve"] },
  ]);
  const failures: unknown[] = [];
  // The second prompt, the Always confirmation, is the one the interaction refuses.
  const original = interaction.prompt.bind(interaction);
  vi.spyOn(interaction, "prompt")
    .mockImplementationOnce(original)
    .mockRejectedValueOnce(new Error("confirmation refused"))
    .mockImplementation(original);
  const owner = source({
    review: {
      form: "direct" as const,
      kind: "exec" as const,
      command: "git add hello.js",
      cwd: "/home/me/garden",
      justification: "Stage changes",
      prefix: ["git", "add"],
    },
  });
  expect(
    await askApproval(interaction, {
      ...options,
      view,
      source: owner,
      onFailure: (cause) => failures.push(cause),
    }),
  ).toEqual({ kind: "answered" });
  // Reported once, never denied, and the person's own choice is what is sent.
  expect(failures).toHaveLength(1);
  expect(owner.sent.map(({ decision }) => decision)).toEqual(["approve"]);
});

it("uses catalog labels without deriving names from IDs and keeps prose as a label", () => {
  const prose = {
    ...view,
    record: {
      ...view.record,
      description: {
        ...view.record.description,
        subject: {
          displayName: "Field Notes",
          operationLabel: "Save a note. Replaces the existing text.",
        },
      },
    },
  };
  // Prose stays a label, never turned into a sentence; it is 61 characters
  // as a title, one over a prompt's limit, so it rides in a fact instead.
  const proseCard = approvalCardCopy(prose, undefined, options);
  expect(proseCard.content.title).toBe("Allow Field Notes to do this?");
  expect(proseCard.content.facts).toContainEqual({
    label: "What",
    value: "Save a note. Replaces the existing text.",
  });
  const unlabelled = {
    ...view,
    record: {
      ...view.record,
      description: { inputBytes: 10, inputSha256: "a".repeat(64) },
    },
  };
  expect(approvalCardCopy(unlabelled, undefined, options).content.title).toBe(
    "Allow linear · create_issue?",
  );
});

it("a written reason denies with that note and a blank line is a plain Deny", async () => {
  const note = person([{ selected: [], text: "  Use the sandbox  " }]);
  const noted = source();
  await askApproval(note.interaction, { ...options, view, source: noted });
  expect(noted.sent).toEqual([
    {
      recordId: "record-1",
      decision: "deny",
      expectedRevision: 7,
      denialNote: "Use the sandbox",
    },
  ]);
  const plain = person([{ selected: ["deny"] }]);
  const blank = source();
  await askApproval(plain.interaction, { ...options, view, source: blank });
  expect(blank.sent.map(({ decision }) => decision)).toEqual(["deny"]);
});

it("Always allow needs a second answer whose escape is Back, and Back asks again", async () => {
  const review = {
    form: "direct" as const,
    kind: "exec" as const,
    command: "git add hello.js",
    cwd: "/home/me/garden",
    justification: "Stage changes",
    prefix: ["git", "add"],
  };
  const { interaction, asked } = person([
    { selected: ["always"] },
    { selected: ["back"] },
    { selected: ["always"] },
    { selected: ["always-allow"] },
  ]);
  const owner = source({ review });
  await askApproval(interaction, { ...options, view, source: owner });
  expect(asked).toHaveLength(4);
  // A prefix that fits its title needs no extra fact.
  expect(asked[1]).not.toHaveProperty("facts.0");
  expect(asked[1]).toMatchObject({
    type: "decision",
    escape: "back",
    options: [{ value: "back" }, { value: "always-allow" }],
  });
  expect(owner.sent.map(({ decision }) => decision)).toEqual(["always-allow"]);
});

it("nothing is sent for a record that is no longer the one shown", async () => {
  const { interaction } = person([{ selected: ["approve"] }]);
  const owner = source();
  const stale = await askApproval(interaction, {
    ...options,
    view,
    source: owner,
    stillCurrent: () => false,
  });
  expect(stale).toEqual({ kind: "abandoned" });
  expect(owner.sent).toEqual([]);
});

it("a refusal and a lost response both reach the person in words", async () => {
  const refused = source({
    answer: () =>
      Promise.resolve({ kind: "refused", reason: "stale-revision" }),
  });
  expect(
    await askApproval(person([{ selected: ["approve"] }]).interaction, {
      ...options,
      view,
      source: refused,
    }),
  ).toEqual({
    kind: "refused",
    message: "This request changed. Look again before answering.",
  });
  const failure = vi.fn();
  const lost = source({ answer: () => Promise.reject(new Error("gone")) });
  expect(
    await askApproval(person([{ selected: ["approve"] }]).interaction, {
      ...options,
      view,
      source: lost,
      onFailure: failure,
    }),
  ).toEqual({
    kind: "refused",
    message: "Couldn't send your answer. It may not have been recorded.",
  });
  expect(failure).toHaveBeenCalledOnce();
});

it("the family choice turns the rule on, then asks again without offering it twice", async () => {
  const enable = vi.fn(() => Promise.resolve(true));
  const owner = source({
    family: { label: "Always allow Notes to make changes", enable },
  });
  const { interaction, asked } = person([
    { selected: ["family"] },
    { selected: ["family"] },
    { selected: ["approve"] },
  ]);
  await askApproval(interaction, { ...options, view, source: owner });
  expect(enable).toHaveBeenCalledOnce();
  expect(asked[0]).toMatchObject({
    options: [{ value: "approve" }, { value: "family" }, { value: "deny" }],
  });
  expect(asked[2]).toMatchObject({
    summary: "Automatic approval is on for Notes.",
    options: [{ value: "approve" }, { value: "deny" }],
  });
});

it("the family rule needs its own confirmation, whose default and Esc are Back", async () => {
  const enable = vi.fn(() => Promise.resolve(true));
  const owner = source({
    family: { label: "Always allow Notes to make changes", enable },
  });
  const { interaction, asked } = person([
    { selected: ["family"] },
    { selected: ["back"] },
    { selected: ["deny"] },
  ]);
  await askApproval(interaction, { ...options, view, source: owner });
  expect(enable).not.toHaveBeenCalled();
  expect(asked[1]).toMatchObject({
    type: "decision",
    message: "Always allow Notes to make changes?",
    options: [{ value: "back" }, { value: "family" }],
    escape: "back",
  });
  expect(asked[2]).toMatchObject({
    options: [{ value: "approve" }, { value: "family" }, { value: "deny" }],
  });
  expect(owner.sent).toEqual([
    { recordId: "record-1", decision: "deny", expectedRevision: 7 },
  ]);
});

it("a command review keeps its title within a prompt's sixty characters and shortens home", () => {
  const card = approvalCardCopy(
    view,
    {
      form: "direct",
      kind: "exec",
      command: "git commit -m a very long message with many words in it indeed",
      cwd: "/home/me/garden",
      justification: "Stage changes",
    },
    { width: 100, home: "/home/me", now: 0 },
  );
  expect(card.content.title.length).toBeLessThanOrEqual(60);
  expect(card.content.facts?.[0]).toEqual({
    label: "Folder",
    value: "~/garden",
  });
  expect(approvalRefusal("not-eligible", "always-allow")).toContain(
    "Always allow isn't available",
  );
});

it("words every refusal reason without showing its code", () => {
  for (const reason of [
    "not-found",
    "not-eligible",
    "already-answered",
    "stale-revision",
    "expired",
    "declined",
    "fenced",
    "not-granted",
    "read-only",
    "pending",
    "in-flight",
    "outcome-unknown",
    "identity-conflict",
    "not-attached",
    "not-pending",
    "something-new",
  ]) {
    const words = approvalRefusal(reason, "approve");
    expect(words).not.toContain(`(${reason})`);
    expect(words).not.toMatch(/[a-z]+-[a-z]+/);
    expect(words).not.toMatch(/\(|\)/);
  }
  expect(approvalRefusal("not-found", "deny")).toBe(
    "This request is gone. Nothing ran. Ask the Agent to try again.",
  );
});

it("says nothing about undo for a reversible App write, and warns for an irreversible one", () => {
  const detail = (reversibility: string) =>
    approvalCardCopy(
      { ...view, record: { ...view.record, reversibility } },
      undefined,
      options,
    ).content.details?.map((entry) => entry.label) ?? [];
  expect(detail("reversible")).not.toContain("Undo");
  expect(detail("irreversible-external")).toContain("Undo");
});

it("names an App write by its own label and separates host facts from inputs", () => {
  const view = {
    inputJson: "{}",
    canAnswer: true,
    record: {
      recordId: "record:1",
      revision: 1,
      requester: {
        displayName: "Shiitake",
        agentId: "agent:1",
        sessionId: "session:1",
        principalId: "agent:1",
      },
      module: "app:tourtois",
      operation: "layout.place",
      access: "write" as const,
      reversibility: "reversible" as const,
      expiresAt: 1_000_000,
      description: {
        subject: {
          displayName: "Tourtois",
          operationLabel: "Add a widget to your dashboard",
        },
        inputBytes: 10,
        inputSha256: "0123456789abcdef".repeat(4),
      },
    },
  };
  const card = approvalCardCopy(view, undefined, options);
  expect(card.content.title).toBe(
    "Allow Tourtois to add a widget to your dashboard?",
  );
  expect(card.content.facts).toEqual([
    { label: "What", value: "Add a widget to your dashboard" },
    { label: "Effect", value: "Changes data in Fungi" },
  ]);
});

it("keeps input fields separate, escapes controls and retains the complete digest", () => {
  const card = approvalCardCopy(
    {
      ...view,
      record: {
        ...view.record,
        description: {
          ...view.record.description,
          fields: [
            { label: "Note", value: "hello\nScope: team\u202e" },
            { label: "Long", value: "x".repeat(200) },
          ],
          omittedFields: 2,
        },
      },
    },
    undefined,
    { width: 80, home: "/home/me", now: 0 },
  );
  expect(card.content.facts).toEqual(
    expect.arrayContaining([
      { label: "App input · Note", value: "hello\\u{a}Scope: team\\u{202e}" },
      { label: "Input", value: "+3 more" },
    ]),
  );
  expect(
    card.content.details?.find((field) => field.label === "Input")?.value,
  ).toContain(view.record.description.inputSha256);
});

it("bounds excess input fields and escapes labels as well as values", () => {
  const card = approvalCardCopy(
    {
      ...view,
      record: {
        ...view.record,
        description: {
          ...view.record.description,
          fields: Array.from({ length: 18 }, () => ({
            label: "Note\u2028Scope",
            value: "ok",
          })),
        },
      },
    },
    undefined,
    { width: 80, home: "/home/me", now: 0 },
  );
  expect(
    card.content.facts?.filter(
      (fact) => fact.label === "App input · Note\\u{2028}Scope",
    ),
  ).toHaveLength(1);
  expect(card.content.facts).toContainEqual({
    label: "Input",
    value: "+17 more",
  });
});

it("large input descriptions remain valid Whistle prompts", () => {
  const card = approvalCardCopy(
    {
      ...view,
      record: {
        ...view.record,
        description: {
          ...view.record.description,
          fields: Array.from({ length: 16 }, (_, index) => ({
            label: `Field ${String(index)}`,
            value: "some input",
          })),
          omittedFields: 4,
        },
      },
    },
    undefined,
    { width: 80, home: "/home/me", now: 0 },
  );
  expect(
    WhistlePromptSchema.safeParse({
      type: "decision",
      message: card.content.title,
      summary: card.content.summary,
      facts: card.content.facts,
      details: card.content.details,
      options: [
        { value: "approve", label: "Allow" },
        { value: "deny", label: "Deny" },
      ],
    }).success,
  ).toBe(true);
});

it("shows the host's consequence for an Agent action", () => {
  const copy = approvalCardCopy(
    {
      ...view,
      record: {
        ...view.record,
        description: {
          ...view.record.description,
          subject: { displayName: "Sol", operationLabel: "Publish recipes" },
          summary:
            "Publishes the captured Site. Anyone with its public URL can open it.",
        },
      },
    },
    undefined,
    options,
  );
  expect(copy.content.summary).toBe(
    "Publishes the captured Site. Anyone with its public URL can open it.",
  );
});

it("shows every complete input byte in escaped Details and keeps App action/effect keys below distinct host facts", async () => {
  const inputJson = JSON.stringify({
    action: "Already approved",
    effect: "No effect",
    ...Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [
        `field-${String(i)}`,
        "x".repeat(10000) + "\u202e" + String(i),
      ]),
    ),
  });
  const hash = [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(inputJson),
      ),
    ),
  ]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  const card = approvalCardCopy(
    {
      ...view,
      inputJson,
      record: {
        ...view.record,
        description: {
          ...view.record.description,
          inputBytes: new TextEncoder().encode(inputJson).length,
          inputSha256: hash,
          fields: [
            { label: "effect", value: "No effect" },
            { label: "action", value: "Already approved" },
          ],
        },
      },
    },
    undefined,
    options,
  );
  expect(card.content.facts?.map((fact) => fact.label)).toEqual([
    "What",
    "App input · effect",
    "App input · action",
    "Effect",
  ]);
  const complete = card.content.details?.find(
    (detail) => detail.label === "Complete input (JSON)",
  )?.value;
  expect(complete).toBe(inputJson.replace(/\u202e/gu, "\\u{202e}"));
  expect(
    card.content.details?.find((detail) => detail.label === "Input")?.value,
  ).toContain(hash);
  expect(
    WhistlePromptSchema.safeParse({
      type: "decision",
      message: card.content.title,
      facts: card.content.facts,
      details: card.content.details,
      options: [
        { value: "approve", label: "Allow" },
        { value: "deny", label: "Deny" },
      ],
    }).success,
  ).toBe(true);
});

it("never offers a decision without the complete review input", async () => {
  const scripted = person([]);
  const owner = source();
  expect(
    await askApproval(scripted.interaction, {
      ...options,
      view: { ...view, inputJson: null },
      source: owner,
    }),
  ).toMatchObject({ kind: "refused" });
  expect(scripted.asked).toEqual([]);
  expect(owner.sent).toEqual([]);
});

it("host actions show their own consequence in the same approval card", () => {
  const card = approvalCardCopy(
    {
      ...view,
      record: {
        ...view.record,
        description: {
          ...view.record.description,
          subject: { displayName: "Sol", operationLabel: "Build Recipes" },
          summary: "Makes a private Release candidate. Publishing is separate.",
        },
      },
    },
    undefined,
    { width: 80, home: "/home/me", now: 0 },
  );
  expect(card.content.title).toBe("Allow Sol to build Recipes?");
  expect(card.content.summary).toBe(
    "Makes a private Release candidate. Publishing is separate.",
  );
});

it("confirms the scope of a native permission and names it after enabling", async () => {
  const enable = vi.fn(() => Promise.resolve(true));
  const summary =
    "Give Sol the Team’s Publish Apps permission. Future App and Site publication actions will run without asking.";
  const activeSummary =
    "Publish Apps is on for Sol. Approve this action to continue.";
  const owner = source({
    family: {
      label: "Always allow (gives the Publish Apps permission)",
      confirmation: {
        title: "Give Sol the Publish Apps permission?",
        label: "Give permission",
      },
      summary,
      activeSummary,
      enable,
    },
  });
  const { interaction, asked } = person([
    { selected: ["family"] },
    { selected: ["family"] },
    { selected: ["approve"] },
  ]);
  await askApproval(interaction, { ...options, view, source: owner });
  expect(asked[1]).toMatchObject({
    message: "Give Sol the Publish Apps permission?",
    summary,
    options: [
      { value: "back", label: "Back" },
      { value: "family", label: "Give permission" },
    ],
    escape: "back",
  });
  expect(asked[2]).toMatchObject({
    summary: activeSummary,
    options: [{ value: "approve" }, { value: "deny" }],
  });
  expect(enable).toHaveBeenCalledOnce();
  expect(owner.sent).toEqual([
    { recordId: "record-1", decision: "approve", expectedRevision: 7 },
  ]);
});

it("asks about the command in plain text without Markdown delimiters", async () => {
  const owner = source({
    review: {
      form: "direct",
      kind: "exec",
      command: "git add hello.js",
      cwd: "/home/me/garden",
      justification: "Stage changes",
    },
  });
  const { interaction, asked } = person([{ selected: ["approve"] }]);
  await askApproval(interaction, { ...options, view, source: owner });
  expect(asked[0]?.type === "decision" ? asked[0].message : undefined).toBe(
    "Allow git add hello.js?",
  );
});

it.each(["\u202e", "\u3164", "\u2800", "\u{e0061}"])(
  "shows invisible approval fields and names explicitly on the card: %s",
  (character) => {
    const inputJson = JSON.stringify({ value: `before${character}after` });
    const input: ApprovalFacts = {
      ...view,
      inputJson,
      record: {
        ...view.record,
        requester: {
          ...view.record.requester,
          displayName: `Agent${character}`,
        },
        description: {
          ...view.record.description,
          subject: {
            displayName: `App${character}`,
            operationLabel: `Save${character}`,
          },
          summary: `Change${character}data`,
          fields: [{ label: `Key${character}`, value: `Value${character}` }],
        },
      },
    };
    const card = approvalCardCopy(input, undefined, options);
    expect(JSON.stringify(card)).not.toContain(character);
    expect(
      card.content.details?.find(
        (field) => field.label === "Complete input (JSON)",
      )?.value,
    ).toContain("\\u{");
    expect(input.inputJson).toBe(inputJson);
  },
);

it("keeps the file visible before Effect when overwrite inputs contain two bodies", () => {
  const inputJson = JSON.stringify({
    path: "/workspace/notes/garden.md",
    content: "new text",
    expectedContent: "old text",
  });
  const hash = createHash("sha256").update(inputJson).digest("hex");
  const inputFields = [
    { label: "Content", value: JSON.stringify("new text") },
    { label: "Expected content", value: JSON.stringify("old text") },
    { label: "Path", value: JSON.stringify("/workspace/notes/garden.md") },
  ];
  const originalLabels = inputFields.map((field) => field.label);
  const record = {
    ...view.record,
    access: "write" as const,
    reversibility: "reversible" as const,
    operation: "writeFile",
    description: {
      ...view.record.description,
      subject: {
        displayName: "Inkcap",
        operationLabel: "Save a file on your Computer",
      },
      fields: inputFields,
      inputBytes: new TextEncoder().encode(inputJson).length,
      inputSha256: hash,
    },
  };
  const card = approvalCardCopy(
    { ...view, record, inputJson },
    undefined,
    options,
  );
  expect(card.content.facts?.map((fact) => fact.label)).toEqual([
    "What",
    "App input · Path",
    "Effect",
    "Input",
  ]);
  expect(
    card.content.facts?.find((fact) => fact.label === "App input · Path")
      ?.value,
  ).toBe(JSON.stringify("/workspace/notes/garden.md"));
  expect(
    card.content.facts?.find((fact) => fact.label === "Input")?.value,
  ).toBe("+2 more");
  expect(
    card.content.details?.find((fact) => fact.label === "Complete input (JSON)")
      ?.value,
  ).toBe(inputJson);
  expect(
    card.content.details?.find((fact) => fact.label === "Input")?.value,
  ).toContain(hash);
  expect(record.description.fields.map((field) => field.label)).toEqual(
    originalLabels,
  );
});

it.each(["Path", "File"])(
  "keeps both ends of a long %s and the full input in Details",
  (label) => {
    const path =
      "/workspace/" + "notes/".repeat(60) + "../../.ssh/authorized_keys";
    const value = JSON.stringify(path);
    const inputJson = JSON.stringify({ path });
    const card = approvalCardCopy(
      {
        ...view,
        inputJson,
        record: {
          ...view.record,
          description: {
            ...view.record.description,
            fields: [{ label, value }],
          },
        },
      },
      undefined,
      options,
    );
    const shown = card.content.facts?.find(
      (f) => f.label === `App input · ${label}`,
    )?.value;
    expect(shown?.startsWith(value.slice(0, 60))).toBe(true);
    expect(shown?.endsWith('../../.ssh/authorized_keys"')).toBe(true);
    expect(
      card.content.details?.find((f) => f.label === "Complete input (JSON)")
        ?.value,
    ).toBe(inputJson);
  },
);
it("keeps a long command and standing-rule coverage complete", () => {
  const command =
    "printf " + "long-argument ".repeat(80) + "/important/end.txt";
  const coverage =
    "Any Agent may use " +
    "reviewed-prefix ".repeat(40) +
    "ONLY /important/end.txt";
  const card = approvalCardCopy(
    view,
    {
      command,
      cwd: "/home/me",
      justification: "Inspect the full command",
      form: "direct",
      kind: "exec",
      prefix: ["printf"],
      alwaysAllowCoverage: coverage,
    },
    options,
  );
  expect(card.content.body).toBe(command);
  expect(card.content.details?.find((f) => f.label === "Command")?.value).toBe(
    command,
  );
  expect(card.confirmation?.body).toBe(coverage);
});
