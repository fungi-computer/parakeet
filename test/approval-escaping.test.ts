import { expect, it } from "vitest";
import {
  approvalCardCopy,
  type ApprovalFacts,
} from "../src/core/approval-decision.js";

const facts: ApprovalFacts = {
  inputJson: "{}",
  record: {
    recordId: "record-1",
    revision: 1,
    requester: {
      displayName: "Agent",
      agentId: "agent",
      sessionId: "session",
      principalId: "principal",
    },
    module: "exec",
    operation: "run",
    access: "external",
    description: { inputBytes: 2, inputSha256: "0123456789abcdef".repeat(4) },
    reversibility: "irreversible-external",
    expiresAt: 10000,
  },
  canAnswer: true,
};
const options = {
  home: "/home/me",
  width: 120,
  now: 0,
  noteLimit: 512,
  stillCurrent: () => true,
  onFailure: () => undefined,
};
const review = {
  command: "git add .",
  cwd: "/home/me",
  justification: "Stage the files",
  form: "direct" as const,
  kind: "exec" as const,
  prefix: ["git", "add"],
};
it("makes hidden command direction controls visible before composing the title", () => {
  const card = approvalCardCopy(
    facts,
    { ...review, command: "echo before\u202eafter" },
    options,
  );
  expect(card.content.title).toBe("Allow echo before\\u{202e}after?");
  expect(card.content.title).not.toContain("\u202e");
});
it("makes hidden standing-rule direction controls visible on the confirmation", () => {
  const card = approvalCardCopy(
    facts,
    { ...review, alwaysAllowCoverage: "Any Agent may use before\u202eafter" },
    options,
  );
  expect(card.confirmation?.body).toBe(
    "Any Agent may use before\\u{202e}after",
  );
  expect(card.confirmation?.body).not.toContain("\u202e");
});
