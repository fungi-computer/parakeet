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

/** The plain sentence for a known code; undefined until one is written. */
export function knownCauseSentence(code: string): string | undefined {
  return knownCodes.get(code);
}

/** `instructions:rejected` as "instructions rejected", for a code with no sentence yet. */
export function humanizedCode(code: string): string {
  return code.replace(/[:_-]+/gu, " ");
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
  const known = knownCauseSentence(parts.code);
  if (known !== undefined) return { kind: "sentence", text: known };
  return {
    kind: "detail",
    text: parts.rest === "" ? humanizedCode(parts.code) : parts.rest,
  };
}
