import { expect, it } from "vitest";
import { hasSavedDraft } from "../src/headless.js";
import {
  draftIdentityScope,
  draftJournal,
  type ParakeetDraftStorage,
} from "../src/core/draft-storage.js";

it("keeps text, images, recalled prompts and unconfirmed sends scoped to their Session", () => {
  const saved = new Map<string, string>();
  const storage: ParakeetDraftStorage = {
    getItem: (key) => saved.get(key) ?? null,
    setItem: (key, value) => {
      saved.set(key, value);
    },
    removeItem: (key) => {
      saved.delete(key);
    },
  };
  const identity = { agentId: "owner", sessionId: "draft" };
  const journal = draftJournal(draftIdentityScope(identity), storage);
  expect(hasSavedDraft(identity, storage)).toBe(false);
  journal.write({ draft: "", pending: [] });
  expect(hasSavedDraft(identity, storage)).toBe(false);
  journal.write({ draft: "Keep this unsent text", pending: [] });
  expect(hasSavedDraft(identity, storage)).toBe(true);
  expect(hasSavedDraft({ ...identity, agentId: "other" }, storage)).toBe(false);
  const image = { type: "image" as const, data: "AA==", mimeType: "image/png" };
  journal.write({ draft: "", images: [image], pending: [] });
  expect(hasSavedDraft(identity, storage)).toBe(true);
  journal.write({ draft: "", omittedImages: 1, pending: [] });
  expect(hasSavedDraft(identity, storage)).toBe(true);
  journal.write({ draft: "", omittedImages: 0, pending: [] });
  expect(hasSavedDraft(identity, storage)).toBe(false);
  journal.write({
    draft: "",
    pending: [
      {
        status: "admitting",
        requestId: "unconfirmed",
        content: "Keep queued text",
        submittedDraft: "Keep queued text",
        delivery: "followUp",
        restoreDraft: true,
      },
    ],
  });
  expect(hasSavedDraft(identity, storage)).toBe(true);
  journal.write({
    draft: "",
    pending: [],
    recall: {
      commandId: "recalled",
      requestId: "recall",
      text: "",
      images: [image],
      delivery: "steer",
    },
  });
  expect(hasSavedDraft(identity, storage)).toBe(true);
});

it("history discovery reads the current journal without writing or removing preview data", () => {
  const calls: string[] = [];
  const storage: ParakeetDraftStorage = {
    getItem: (key) => {
      calls.push(`read:${key}`);
      return JSON.stringify({ draft: "Keep my draft", pending: [] });
    },
    setItem: () => {
      calls.push("write");
    },
    removeItem: () => {
      calls.push("remove");
    },
  };
  expect(hasSavedDraft({ agentId: "owner", sessionId: "draft" }, storage)).toBe(
    true,
  );
  expect(calls).toEqual(['read:fungi.parakeet.drafts.v2:["owner","draft"]']);
});
