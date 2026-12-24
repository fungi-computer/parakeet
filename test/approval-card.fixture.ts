import type {
  ApprovalAnswerInput,
  ApprovalAnswerResult,
  ApprovalFacts,
  ApprovalReview,
  ApprovalSource,
} from "../src/core/approval-decision.js";

export const fingerprint = "f".repeat(64);

export type ApprovalChanges = Readonly<{
  recordId?: string;
  revision?: number;
  fingerprint?: string;
  inputJson?: string | null;
  requestedAt?: number;
  expiresAt?: number;
  reversibility?: string;
  description?: Partial<ApprovalFacts["record"]["description"]>;
}>;

export function request(changes: ApprovalChanges = {}): ApprovalFacts {
  return {
    inputJson:
      changes.inputJson === undefined ? '{"title":"Moss"}' : changes.inputJson,
    canAnswer: true,
    fingerprint: changes.fingerprint ?? fingerprint,
    record: {
      recordId: changes.recordId ?? "record-1",
      revision: changes.revision ?? 7,
      requester: {
        displayName: "Gardener",
        agentId: "agent-1",
        sessionId: "session-1",
        principalId: "principal-1",
      },
      module: "attachment-1",
      operation: "notes.save",
      access: "write",
      description: {
        subject: {
          origin: "app",
          displayName: "Notes",
          operationLabel: "Save a note",
        },
        inputBytes: 16,
        inputSha256: "0123456789abcdef".repeat(4),
        ...changes.description,
      },
      reversibility: changes.reversibility ?? "reversible",
      requestedAt: changes.requestedAt ?? 1,
      expiresAt: changes.expiresAt ?? Date.now() + 3_600_000,
    },
  };
}

export const review: ApprovalReview = {
  form: "direct",
  kind: "exec",
  command: "git add hello.js",
  cwd: "/home/me/garden",
  justification: "Stage changes",
  prefix: ["git", "add"],
  alwaysAllowCoverage: "Any git add in this project",
};

/** One source whose request can change, and every answer it was sent. */
export function approvalSource(
  first: ApprovalFacts,
  options: Readonly<{
    review?: ApprovalReview;
    family?: ApprovalSource["family"];
    answer?: () => Promise<ApprovalAnswerResult>;
  }> = {},
) {
  let view: ApprovalFacts | undefined = first;
  const sent: ApprovalAnswerInput[] = [];
  const listeners = new Set<() => void>();
  const source: ApprovalSource = {
    snapshot: () => view,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    review: options.review,
    family: options.family,
    answer: (input) => {
      sent.push(input);
      return options.answer?.() ?? Promise.resolve({ kind: "answered" });
    },
  };
  return {
    source,
    sent,
    publish: (next: ApprovalFacts | undefined) => {
      view = next;
      for (const listener of listeners) listener();
    },
  };
}
