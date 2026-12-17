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

export function stopCause(cause: string | undefined): StopCause {
  const text = cause?.replace(/[.\s]+$/u, "") ?? "";
  if (text === "") return { kind: "none" };
  const parts = splitDiagnosticCode(text);
  if (parts === undefined) return { kind: "detail", text };
  const known =
    parts.code === "tools:unavailable"
      ? toolSetupSentences.get(parts.rest)
      : knownCauseSentence(parts.code);
  if (known !== undefined) return { kind: "sentence", text: known };
  return {
    kind: "detail",
    text: parts.rest === "" ? humanizedCode(parts.code) : parts.rest,
  };
}
