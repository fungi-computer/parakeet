import { boundedDiagnostic } from "@fungi.computer/bird-dog/effect";

/** `<area>:<reason>` diagnostic code, alone or leading a human sentence. */
const diagnosticCode = /^([a-z]+):([a-z][a-z-]*)(?::\s*(.*))?$/su;

/** A diagnostic split into its code and whatever human text followed it. */
export type DiagnosticParts = Readonly<{
  /** The `area:reason` code. */
  code: string;
  /** The human text after it, empty when the code stood alone. */
  rest: string;
}>;

/** Split `area:reason` or `area:reason: sentence`; undefined for plain words. */
export function splitDiagnosticCode(text: string): DiagnosticParts | undefined {
  const match = diagnosticCode.exec(text.trim());
  if (match === null) return undefined;
  return {
    code: `${match[1] ?? ""}:${match[2] ?? ""}`,
    rest: match[3]?.trim() ?? "",
  };
}

/** The one table of whole sentences for the codes a person can meet. */
const knownCodes: ReadonlyMap<string, string> = new Map([
  [
    "instructions:rejected",
    "Shiitake couldn't get ready to answer, so nothing ran. Try again. If it happens again, start a new conversation.",
  ],
]);

/**
 * Whole sentences for each closed reason tool setup can name. The run's own
 * words never reach the thread: only these reasons do.
 */
const toolSetupSentences: ReadonlyMap<string, string> = new Map([
  [
    "connectors-unavailable",
    "Shiitake couldn't load your connected Apps, so nothing ran. This may happen again until they are fixed.",
  ],
  [
    "computer-unavailable",
    "Shiitake couldn't reach your Computer, so nothing ran. Check that it is running, then try again.",
  ],
  [
    "source-unavailable",
    "One of Shiitake's tool sources couldn't load, so nothing ran. This may happen again until it is fixed.",
  ],
  [
    "source-changing",
    "Your tools were still changing, so nothing ran. Try again in a moment.",
  ],
  [
    "runtime-closed",
    "Shiitake's tools had just shut down, so nothing ran. Try again.",
  ],
  [
    "no-tool-runtime",
    "Shiitake's tools are misconfigured on our side, so nothing ran. This isn't something you did.",
  ],
  [
    "runtime-invalid",
    "Shiitake's tools are misconfigured on our side, so nothing ran. This isn't something you did.",
  ],
  [
    "tools-invalid",
    "Shiitake's tools are misconfigured on our side, so nothing ran. This isn't something you did.",
  ],
  [
    "lease-failed",
    "Shiitake couldn't load its tools, so nothing ran. This may happen again until it is fixed.",
  ],
]);

/** The plain sentence for a known code; undefined until one is written. */
export function knownCauseSentence(code: string): string | undefined {
  return knownCodes.get(code);
}

/** `instructions:rejected` as "instructions rejected", for a code with no sentence yet. */
export function humanizedCode(code: string): string {
  return code.replace(/[:_-]+/gu, " ");
}

/**
 * Text that only identifies a run for its owner: run and Session ids, provider
 * and model slugs. It is useful in inspection, never a reason a person can read.
 */
export function ownerOnlyDiagnostic(text: string): boolean {
  return (
    text.includes("reason_unavailable:") || /\b(?:run|session)=/iu.test(text)
  );
}

/**
 * What the thread says about why a run stopped. A known code is its plain
 * sentence; an unknown code is shown humanized beside the caller's generic
 * stopped line, never hidden; a code leading a human sentence keeps the
 * sentence. Anything else is already words and passes through.
 */
export type StopCause =
  | Readonly<{ kind: "sentence"; text: string }>
  | Readonly<{ kind: "detail"; text: string }>
  | Readonly<{ kind: "none" }>;

/** `source-unavailable (hub-team-git)`: the sentence names those tools. */
const namedSource = /^source-unavailable \(([a-z0-9][a-z0-9._-]*)\)$/u;

function toolSetupSentence(reason: string): string | undefined {
  const id = namedSource.exec(reason)?.[1];
  if (id === undefined) return toolSetupSentences.get(reason);
  const name = id.replace(/^hub-(?:agent-)?/u, "").replace(/[._-]+/gu, " ");
  return `Shiitake's ${name} tools couldn't load, so nothing ran. This may happen again until they are fixed.`;
}

export function stopCause(cause: string | undefined): StopCause {
  const text = cause?.replace(/[.\s]+$/u, "") ?? "";
  if (text === "") return { kind: "none" };
  const parts = splitDiagnosticCode(text);
  if (parts === undefined) return { kind: "detail", text };
  const known =
    parts.code === "tools:unavailable"
      ? toolSetupSentence(parts.rest)
      : knownCauseSentence(parts.code);
  if (known !== undefined) return { kind: "sentence", text: known };
  return {
    kind: "detail",
    text: parts.rest === "" ? humanizedCode(parts.code) : parts.rest,
  };
}

const restarted =
  "The Agent was restarted while it was answering. Try again to send your message again.";
const recordsUnavailable =
  "The Agent stopped because this run's records couldn't be read or saved. Try again in a moment.";

/** Why the run scheduler itself ended a run, as it words or codes it. */
const schedulerSentences: ReadonlyMap<string, string> = new Map([
  ["Execution disappeared without a recovery policy", restarted],
  ["store_unavailable", recordsUnavailable],
  ["claim_unavailable", recordsUnavailable],
  ["settlement_rejected", recordsUnavailable],
  ["liveness_unavailable", recordsUnavailable],
  ["wake_unavailable", recordsUnavailable],
]);

/** The scheduler's codes for a fault of ours, worth quoting to support. */
const internalCodes: ReadonlySet<string> = new Set([
  "execution_defect",
  "execution_failed",
  "drain_failed",
  "store_invalid",
  "retry_policy_missing",
]);

/** The view state's words for a failed run that recorded nothing. */
export const unnamedRunStop = "The Agent stopped and gave no reason";

/** What stands in where nothing recorded why; none of these names a cause. */
const unnamedStops: ReadonlySet<string> = new Set([
  "Run failed without a diagnostic",
  "Run was interrupted",
  "execution_interrupted",
  unnamedRunStop,
]);

const exhaustedRecovery = /^Restart recovery budget exhausted\b/u;

/**
 * What the thread says when a run ended without finishing: the cause and the
 * next step. Where no cause was reported it says so, and gives the reference
 * support needs to find the run.
 */
export function runStopSentence({
  cause,
  reference,
}: Readonly<{ cause: string | undefined; reference: string }>): string {
  const bounded = cause === undefined ? undefined : boundedDiagnostic(cause);
  // A run or Session id is not a reason; the run id is still the reference.
  const run = /\brun=([\w-]+)/u.exec(bounded ?? "")?.[1] ?? reference;
  const quote = `write to support@fungi.computer and quote ${run}.`;
  const text = bounded?.replace(/[.\s]+$/u, "") ?? "";
  const scheduled = schedulerSentences.get(text);
  if (scheduled !== undefined) return scheduled;
  if (exhaustedRecovery.test(text))
    return `The Agent was restarted too many times to finish this answer. Try again; if it happens again, ${quote}`;
  if (internalCodes.has(text))
    return `The Agent stopped on an internal error. Try again; if it happens again, ${quote}`;
  const stop = stopCause(
    bounded === undefined ||
      ownerOnlyDiagnostic(bounded) ||
      unnamedStops.has(text)
      ? undefined
      : bounded,
  );
  if (stop.kind === "sentence") return stop.text;
  if (stop.kind === "detail") return `The Agent stopped: ${stop.text}.`;
  return `The Agent stopped and the cause wasn't reported. Try again; if it happens again, ${quote}`;
}

/** What stands in for a send that failed without a word about why. */
export const unnamedAdmissionFailure = "Your message wasn't accepted";

/** Why a message never reached the Agent, in the words its row shows. */
export function unsentSentence(
  message: string,
  reason: string | undefined,
): string {
  const bounded = reason === undefined ? undefined : boundedDiagnostic(reason);
  const cause = stopCause(
    bounded === undefined ||
      bounded === unnamedAdmissionFailure ||
      ownerOnlyDiagnostic(bounded)
      ? undefined
      : bounded,
  );
  return cause.kind === "none"
    ? `${message} wasn’t sent, and we don’t know why. Try again.`
    : `${message} wasn’t sent: ${cause.text.replace(/[.\s]+$/u, "")}.`;
}
