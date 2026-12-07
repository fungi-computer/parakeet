import * as Redacted from "effect/Redacted";

/** Report an operation failure without exposing Session or tool contents. */
export function reportFailure(operation: string, cause: unknown): void {
  console.error(
    JSON.stringify({
      event: "parakeet_operation_failed",
      operation,
      causeKind: cause instanceof Error ? "error" : "non_error",
    }),
    Redacted.make(cause),
  );
}

/** What a person reads when Stop could not stop the turn, naming the cause. */
export function stopFailureMessage(cause: unknown): string {
  const reason =
    cause instanceof Error && cause.message.trim().length > 0
      ? cause.message.trim()
      : "the stop request failed";
  return `Couldn't stop the turn: ${reason}`;
}
