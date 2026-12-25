import { expect, it } from "vitest";
import {
  runStopSentence,
  stopCause,
  unsentSentence,
} from "../src/core/stop-cause.js";

it("never lets a bare area:reason code reach the thread", () => {
  expect(stopCause("instructions:rejected.")).toEqual({
    kind: "sentence",
    text: "Shiitake couldn't get ready to answer, so nothing ran. Try again. If it happens again, start a new conversation.",
  });
  // An unknown code is never hidden: it is shown humanized.
  expect(stopCause("boundary:category")).toEqual({
    kind: "detail",
    text: "boundary category",
  });
  // A code leading a human sentence keeps the sentence only.
  expect(stopCause("model:rejected: Provider is overloaded")).toEqual({
    kind: "detail",
    text: "Provider is overloaded",
  });
  expect(stopCause("Provider is overloaded.")).toEqual({
    kind: "detail",
    text: "Provider is overloaded",
  });
  expect(stopCause(undefined)).toEqual({ kind: "none" });
});

it("says why a message was not sent, or plainly that nobody knows", () => {
  expect(unsentSentence("Your message", "The connection was lost.")).toBe(
    "Your message wasn’t sent: The connection was lost.",
  );
  expect(
    unsentSentence("Your message", "model:rejected: Provider is overloaded"),
  ).toBe("Your message wasn’t sent: Provider is overloaded.");
  for (const nothing of [
    undefined,
    "",
    "Your message wasn't accepted",
    "reason_unavailable:model run=run_1",
  ])
    expect(unsentSentence("Your message", nothing)).toBe(
      "Your message wasn’t sent, and we don’t know why. Try again.",
    );
});

it.each([
  ["connectors-unavailable", "Shiitake couldn't load your connected Apps"],
  ["computer-unavailable", "Shiitake couldn't reach your Computer"],
  ["source-unavailable", "One of Shiitake's tool sources couldn't load"],
  ["source-unavailable (hub-team-git)", "Shiitake's team git tools couldn't"],
  ["source-unavailable (hub-agent-self)", "Shiitake's self tools couldn't"],
  ["source-changing", "Your tools were still changing"],
  ["runtime-closed", "Shiitake's tools had just shut down"],
  ["no-tool-runtime", "Shiitake's tools are misconfigured on our side"],
  ["runtime-invalid", "Shiitake's tools are misconfigured on our side"],
  ["tools-invalid", "Shiitake's tools are misconfigured on our side"],
  ["lease-failed", "Shiitake couldn't load its tools"],
])("renders the %s tool-setup reason as a plain sentence", (reason, start) => {
  const cause = stopCause(`tools:unavailable: ${reason}`);
  expect(cause.kind).toBe("sentence");
  if (cause.kind !== "sentence") return;
  expect(cause.text.startsWith(start)).toBe(true);
  expect(cause.text).not.toMatch(/lease|tools:|start a new conversation/iu);
});

const said = (cause: string | undefined) =>
  runStopSentence({ cause, reference: "command-1" });

it.each([
  [undefined],
  ["Run failed without a diagnostic"],
  ["Run was interrupted"],
  ["execution_interrupted"],
])("says the cause wasn't reported for %s, with a reference", (cause) => {
  expect(said(cause)).toBe(
    "The Agent stopped and the cause wasn't reported. Try again; if it happens again, write to support@fungi.computer and quote command-1.",
  );
});

it("quotes the run's own id when the diagnostic names one", () => {
  const sentence = said(
    "reason_unavailable: run=run_abc; provider=unknown; model=m",
  );
  expect(sentence).toContain("quote run_abc.");
  expect(sentence).not.toContain("provider");
});

it.each([
  [
    "Execution disappeared without a recovery policy",
    "The Agent was restarted while it was answering.",
  ],
  [
    "Restart recovery budget exhausted (3 recoveries)",
    "The Agent was restarted too many times",
  ],
  ["store_unavailable", "records couldn't be read or saved"],
  ["execution_defect", "internal error"],
  ["model:rejected: Provider is overloaded", "Provider is overloaded."],
])("words the cause of %s", (cause, words) => {
  expect(said(cause)).toContain(words);
});
