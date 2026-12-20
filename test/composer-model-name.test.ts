import { expect, it } from "vitest";
import { composerModelName } from "../src/core/composer-model-name.js";

it("uses the maintained provider label when it knows the execution identity", () => {
  expect(
    composerModelName({
      provider: "openai",
      model: "gpt-6.3-astra",
    }),
  ).toBe("GPT-6.3 Astra");
});

it("preserves the actual hosted Kimi K3 identity when Pi has no label for it", () => {
  expect(
    composerModelName({ provider: "openai", model: "moonshotai/kimi-k3" }),
  ).toBe("openai/moonshotai/kimi-k3");
});

it("does not duplicate the provider on an already qualified identity", () => {
  expect(
    composerModelName({
      provider: "openai",
      model: "openai/moonshotai/kimi-k3",
    }),
  ).toBe("openai/moonshotai/kimi-k3");
});
