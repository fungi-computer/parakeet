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
