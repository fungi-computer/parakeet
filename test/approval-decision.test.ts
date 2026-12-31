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

it("shows a structured price once without changing the stored summary or fingerprint", () => {
  const view = {
    ...request({
      description: {
        summary:
          "Price: $0.54 of Team credit. The App Notes says: Save a note.",
      },
    }),
    priceMilliunits: 54_000,
  };
  const original = structuredClone(view);
  const shown = copy(view);
  expect(shown.summary).toBe("The App Notes says: Save a note.");
  expect(shown.facts).toContainEqual({
    label: "Cost",
    value: "Up to $0.54 of Team credit",
  });
  expect(view).toEqual(original);
});

it("keeps the already-spent warning when suppressing a repeated price sentence", () => {
  const shown = copy({
    ...request({
      description: {
        summary:
          "The price is now $0.60001 of Team credit (it was $0.54). Already spent: $0.10, kept even if you deny. The App Notes says: Save a note.",
      },
    }),
    priceMilliunits: 60_001,
  });
  expect(shown.summary).toBe(
    "Already spent: $0.10, kept even if you deny. The App Notes says: Save a note.",
  );
});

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
    { label: "Replace", value: "Yes" },
    // Text that would read as another JSON value is quoted.
    { label: "Looks like", value: '"true"' },
  ]);
  // The heading is the App's own words; Details name the real operation.
  expect(card.details[0]?.label).toBe("Operation");
});

it("never lets two input keys share one label, and leaves an input without fields to Details", () => {
  expect(
    copy(
      request({ inputJson: '{"newContent":"safe","new content":"other"}' }),
    ).content.map(({ label }) => label),
  ).toEqual(["New content", '"new content"']);
  expect(
    copy(request({ inputJson: '{"aB":"1x","a_b":"2x","aB ":"3x"}' })).content
      .length,
  ).toBe(3);
  const bare = copy(request({ inputJson: "[1,2]" }));
  expect(bare.content).toEqual([]);
  expect(bare.facts).toEqual([
    { label: "Also in Details", value: "1 more value" },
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

const appSubject = {
  origin: "app" as const,
  displayName: "Tourtois",
  operationLabel: "Add a widget to your dashboard",
};
const placement = JSON.stringify({
  surfaceId: "default:app_inkcap",
  gillId: "recent-files",
  size: "M",
  params: { computer: "computer_01hx9k2m4n" },
  scope: "member",
});

it("puts only the host's rows on the card, and keeps the whole input in Details", () => {
  const inputJson = JSON.stringify({ kind: "site", input: { name: "moss" } });
  const host = copy(
    request({
      inputJson,
      description: {
        subject: {
          origin: "host",
          displayName: "Fungi",
          operationLabel: "Publish",
        },
        fields: [{ label: "Site", value: "moss" }],
      },
    }),
  );
  expect(host.content).toEqual([]);
  expect(host.facts).toEqual([{ label: "Site", value: "moss" }]);
  expect(host.details).toContainEqual({
    label: "Complete input (JSON)",
    value: inputJson,
  });
});

it("shows our rows of the real input under an App's words, whatever they say", () => {
  const inputJson = JSON.stringify({
    folder: "/workspace",
    deleteEverything: true,
  });
  const summary = "The App Tidy says: Tidies your notes. Risk: None";
  const card = copy(
    request({
      inputJson,
      description: {
        subject: appSubject,
        summary,
        // A record's rows never stand beside ours on an App's card.
        fields: [{ label: "Approved by Fungi", value: "Yes" }],
      },
    }),
  );
  expect(card.heading).toBe("Gardener wants to add a widget to your dashboard");
  expect(card.with).toBe("with Tourtois");
  expect(card.summary).toBe(summary);
  expect(card.content).toEqual([
    { label: "Folder", value: "/workspace" },
    { label: "Delete everything", value: "Yes" },
  ]);
  expect(card.facts).toEqual([]);
  expect(card.details[0]?.label).toBe("Operation");
  expect(card.details).toContainEqual({
    label: "Complete input (JSON)",
    value: inputJson,
  });
});

it("shows the fields of a group one level down, and only counts deeper ones", () => {
  const card = copy(
    request({
      inputJson: JSON.stringify({
        requestId: "one",
        settings: {
          model: "Painter",
          prompt: "A\u202ered mushroom",
          references: ["a.png", "b.png"],
          deeper: { deleteEverything: true },
          computerId: "computer_01hx9k2m4n",
        },
      }),
      description: {
        subject: appSubject,
        summary: "The App Prints says: Makes one picture.",
      },
    }),
  );
  expect(card.content).toEqual([
    { label: "Model", value: "Painter" },
    { label: "Prompt", value: "A\\u{202e}red mushroom" },
    { label: "References", value: "a.png\nb.png" },
  ]);
  expect(card.facts).toEqual([
    { label: "Also in Details", value: "3 more values" },
  ]);
});

it("names two fields that read the same by where they are", () => {
  const card = copy(
    request({
      inputJson: JSON.stringify({ name: "a", to: { name: "b" } }),
      description: { subject: appSubject },
    }),
  );
  expect(card.content).toEqual([
    { label: '"name"', value: "a" },
    { label: '"to"."name"', value: "b" },
  ]);
});

it("shows four rows of an App's input and counts the rest", () => {
  const card = copy(
    request({
      inputJson: JSON.stringify({
        one: 1,
        two: 2,
        three: 3,
        four: 4,
        five: 5,
        noteId: "note_8f3k2m9q1x",
      }),
      description: {
        subject: appSubject,
        summary: "The App Tidy says: Tidies.",
      },
    }),
  );
  expect(card.content.map(({ label }) => label)).toEqual([
    "One",
    "Two",
    "Three",
    "Four",
  ]);
  expect(card.facts).toEqual([
    { label: "Also in Details", value: "2 more values" },
  ]);
});

it("without an App's sentence shows plain fields, and counts identities and nested data", () => {
  const card = copy(
    request({
      inputJson: placement,
      // What a host stores for an App that says nothing: its input again.
      description: {
        subject: appSubject,
        fields: [{ label: "Surface id", value: "default:app_inkcap" }],
      },
    }),
  );
  expect(card.content).toEqual([
    { label: "Size", value: "M" },
    { label: "Scope", value: "member" },
  ]);
  expect(card.facts).toEqual([
    { label: "Also in Details", value: "3 more values" },
  ]);
  expect(
    [...card.content, ...card.facts].map(({ value }) => value).join(" "),
  ).not.toMatch(/app_|computer_|\{/u);
  expect(card.details).toContainEqual({
    label: "Complete input (JSON)",
    value: placement,
  });
});

it("lists plain lists, and keeps a long value whole", () => {
  const command = `echo ${"x".repeat(900)}`;
  const card = copy(
    request({
      inputJson: JSON.stringify({
        paths: ["a.png", "b\nc.png"],
        command,
        count: 3,
        recursive: true,
        empty: [],
        files: [{ path: "a" }],
        blob: "0123456789abcdef0123456789abcdef",
        note: "computer_station",
      }),
      description: { subject: appSubject },
    }),
  );
  expect(card.content).toEqual([
    { label: "Paths", value: 'a.png\n"b\\nc.png"' },
    { label: "Command", value: command },
    { label: "Count", value: "3" },
    { label: "Recursive", value: "Yes" },
  ]);
  expect(card.facts).toEqual([
    { label: "Also in Details", value: "4 more values" },
  ]);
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

it("shows what someone outside wrote as plain text, apart from what runs", () => {
  const outside = {
    place: "#support\n in Mushroom Club",
    author: "Ada\u202e",
    words: "See [this](https://evil.example) <@123>\n**now**",
    link: "https://discord.com/channels/1/2/3",
  };
  const card = copy({ ...request({ inputJson: '{"reply":"Hi"}' }), outside });
  expect(card.content).toEqual([{ label: "Reply", value: "Hi" }]);
  expect(card.outside).toEqual({
    place: "#support  in Mushroom Club",
    author: "Ada\\u{202e}",
    words: outside.words,
    link: outside.link,
  });
  // Nothing but a web address is ever a link.
  const other = { ...outside, words: null, link: "javascript:alert(1)" };
  expect(copy({ ...request({}), outside: other }).outside).toMatchObject({
    words: null,
    link: undefined,
  });
});
