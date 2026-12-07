import { expect, it } from "vitest";
import { stopCause } from "../src/core/stop-cause.js";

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

it.each([
  ["connectors-unavailable", "Shiitake couldn't load your connected Apps"],
  ["computer-unavailable", "Shiitake couldn't reach your Computer"],
  ["source-unavailable", "One of Shiitake's tool sources couldn't load"],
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
