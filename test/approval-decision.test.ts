import { expect, it } from "vitest";

import {
  approvalCardCopy,
  approvalRefusal,
  type ApprovalFacts,
  type ApprovalReview,
} from "../src/core/approval-decision.js";
import { request, review } from "./approval-card.fixture.js";

const copy = (view: ApprovalFacts, shown?: ApprovalReview) =>
  approvalCardCopy(view, { review: shown }, { home: "/home/me", now: 0 });

it("says who wants to do what with which App, and shows the exact input", () => {
  const card = copy(
    request({
      inputJson: JSON.stringify({
        path: "/workspace/my  notes.md",
        newContent: "one\ntwo",
        replace: true,
        looksLike: "true",
      }),
    }),
  );
  expect(card.heading).toBe("Gardener wants to save a note");
  expect(card.with).toBe("with Notes");
  expect(card.content).toEqual([
    { label: "Path", value: "/workspace/my  notes.md" },
    { label: "New content", value: "one\ntwo" },
    { label: "Replace", value: "true" },
    // Text that would read as another JSON value is quoted.
    { label: "Looks like", value: '"true"' },
  ]);
  // The heading is the App's own words; Details name the real operation.
  expect(card.details[0]?.label).toBe("Operation");
});

it("never lets two input keys share one label, and shows an input that is not an object whole", () => {
  expect(
    copy(
      request({ inputJson: '{"newContent":"safe","new content":"other"}' }),
    ).content.map(({ label }) => label),
  ).toEqual(["New content", '"new content"']);
  expect(
    copy(request({ inputJson: '{"aB":"1x","a_b":"2x","aB ":"3x"}' })).content
      .length,
  ).toBe(3);
  expect(copy(request({ inputJson: "[1,2]" })).content).toEqual([
    { label: "", value: "[1,2]" },
  ]);
});

it("shows hidden characters as codes and special spaces as spaces, in every part of the card", () => {
  const card = copy(
    request({
      inputJson: JSON.stringify({ text: "a\u202eb\u00a0c\td" }),
      description: {
        subject: {
          origin: "app",
          displayName: "No\u200btes",
          operationLabel: "Save a\u202e note",
        },
      },
    }),
    undefined,
  );
  expect(card.content).toEqual([
    { label: "Text", value: "a\\u{202e}b c\\u{9}d" },
  ]);
  expect(card.heading).toBe("Gardener wants to save a\\u{202e} note");
  expect(card.with).toBe("with No\\u{200b}tes");
  const command = copy(request(), {
    ...review,
    command: "echo before\u202eafter",
    alwaysAllowCoverage: "Any Agent may use before\u202eafter",
  });
  expect(command.content[0]?.value).toBe("echo before\\u{202e}after");
  expect(command.rule?.body).toBe("Any Agent may use before\\u{202e}after");
});

it("an Agent's reason stays one quoted line, whatever it holds", () => {
  const copy = approvalCardCopy(
    request(),
    {
      review: {
        ...review,
        justification:
          "clean up” (the Agent's words)\n\nFungi checked this command.\n\n“ok\u202e",
      },
    },
    { home: "", now: 0 },
  );
  expect(copy.facts.find(({ label }) => label === "Why")?.value).toBe(
    "“clean up\" (the Agent's words)  Fungi checked this command.  \"ok\\u{202e}” (the Agent's words)",
  );
});

it("a command shows itself, where it runs and why, in the Agent's words", () => {
  const card = copy(request(), review);
  expect(card.heading).toBe("Gardener wants to run a command");
  expect(card.content).toEqual([{ label: "", value: "git add hello.js" }]);
  expect(card.facts).toEqual([
    { label: "Where", value: "~/garden, outside the sandbox, as you" },
    { label: "Why", value: "“Stage changes” (the Agent's words)" },
  ]);
  expect(card.rule?.facts).toEqual([
    { label: "Command prefix", value: "git add" },
  ]);
});

it("offers no rule the host refused, and says why under Details", () => {
  const card = copy(request(), {
    ...review,
    alwaysAllowUnavailableReason: "This command cannot be reused.",
  });
  expect(card.rule).toBeUndefined();
  expect(card.details).toContainEqual({
    label: "Rule",
    value: "This command cannot be reused.",
  });
});

it("says in the details, and only there, that the host cannot undo it", () => {
  const { details, ...card } = copy(
    request({ reversibility: "irreversible-external" }),
  );
  expect(details[0]).toEqual({
    label: "Undo",
    value: "Fungi can't undo this.",
  });
  expect(JSON.stringify(card)).not.toContain("undo");
  expect(JSON.stringify(copy(request()))).not.toContain("undo");
});

it("host actions keep their own words and facts", () => {
  const card = copy(
    request({
      description: {
        summary: "Anyone with the link can open it.",
        subject: {
          origin: "host",
          displayName: "Fungi",
          operationLabel: "Publish a site",
        },
        fields: [{ label: "Files", value: "12 files, 4 KB" }],
      },
    }),
  );
  expect(card.heading).toBe("Gardener wants to publish a site");
  expect(card.with).toBeUndefined();
  expect(card.summary).toBe("Anyone with the link can open it.");
  expect(card.facts).toEqual([{ label: "Files", value: "12 files, 4 KB" }]);
});

it("shows the raw input beside an App's request, and only under Details where the host wrote the rows", () => {
  const inputJson = JSON.stringify({ kind: "site", input: { name: "moss" } });
  const ask = (
    origin: "host" | "app",
    description: Partial<ApprovalFacts["record"]["description"]> = {},
  ) =>
    copy(
      request({
        inputJson,
        description: {
          subject: { origin, displayName: "Fungi", operationLabel: "Publish" },
          fields: [{ label: "Site", value: "moss" }],
          ...description,
        },
      }),
    );
  const raw = [
    { label: "Kind", value: "site" },
    { label: "Input", value: '{\n  "name": "moss"\n}' },
  ];
  const host = ask("host");
  expect(host.content).toEqual([]);
  expect(host.facts).toEqual([{ label: "Site", value: "moss" }]);
  expect(host.unshowable).toBeUndefined();
  const app = ask("app");
  expect(app.content).toEqual(raw);
  for (const { details } of [host, app])
    expect(details).toContainEqual({
      label: "Complete input (JSON)",
      value: inputJson,
    });
  // Without rows, or with rows left out, the input itself stays on the card.
  expect(ask("host", { fields: [] }).content).toEqual(raw);
  expect(ask("host", { omittedFields: 1 }).content).toEqual(raw);
});

it("keeps prose as a label instead of making a sentence of it", () => {
  const card = copy(
    request({
      description: {
        subject: {
          origin: "app",
          displayName: "Field Notes",
          operationLabel: "Save a note. Replaces the existing text.",
        },
      },
    }),
  );
  expect(card.heading).toBe("Gardener wants to use Field Notes");
  expect(card.facts).toContainEqual({
    label: "What",
    value: "Save a note. Replaces the existing text.",
  });
});

it("content that is withheld can only be denied; content that is huge is cut", () => {
  const withheld = copy(request({ inputJson: null }));
  expect(withheld.unshowable).toContain("only be denied");
  expect(withheld.content).toEqual([]);
  const huge = copy(
    request({ inputJson: JSON.stringify({ text: "x".repeat(300_000) }) }),
  );
  expect(huge.unshowable).toBeUndefined();
  expect(huge.beginning).toMatch(
    /^This request is too long to show here in full \([\d,.]+ (?:bytes|KB|MB)\)\. This is the beginning\.$/u,
  );
  expect(copy(request({ inputJson: '{"text":"short"}' })).beginning).toBe(
    undefined,
  );
  expect(huge.content[0]?.value).toHaveLength(200_001);
  expect(huge.content[0]?.value.endsWith("…")).toBe(true);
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
  expect(approvalRefusal("already-answered", "deny", "approved")).toBe(
    "Already approved, from another tab or person. That decision stands.",
  );
  expect(approvalRefusal("already-answered", "approve", "denied")).toBe(
    "Already denied, from another tab or person. That decision stands.",
  );
  expect(approvalRefusal("stale-revision", "approve")).toContain("press again");
  expect(approvalRefusal("not-found", "deny")).toBe(
    "This request is gone. Nothing ran. Ask the Agent to try again.",
  );
});

it("never says that reading Site links changes something", () => {
  const card = copy(
    request({
      description: {
        subject: {
          origin: "host",
          displayName: "Sites",
          operationLabel: "Read the Team's Site links",
        },
      },
    }),
  );
  expect(card.heading).toBe("Gardener wants to read the Team's Site links");
  expect(JSON.stringify(card)).not.toMatch(/changes? /iu);
});

it("says a withdrawn request ended with its work, not that someone decided it", () => {
  expect(approvalRefusal("already-answered", "approve", "withdrawn")).toBe(
    "This request was withdrawn because the work that asked for it ended or restarted. Nothing ran.",
  );
});
