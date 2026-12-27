import { expect, it } from "vitest";
import { composerModelName } from "../src/core/composer-model-name.js";
import { composerModel } from "../src/host-facts.js";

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

it.each(["@fungi", "fungi"])(
  "labels gateway-qualified Luna for %s",
  (provider) => {
    expect(composerModelName({ provider, model: "openai/gpt-6-luna" })).toBe(
      "GPT-6 Luna",
    );
  },
);

it("preserves an unknown gateway identity without guessing a label", () => {
  expect(
    composerModelName({ provider: "@fungi", model: "openai/not-in-catalog" }),
  ).toBe("@fungi/openai/not-in-catalog");
});

it("names a chosen or answering model as the host's picker does", () => {
  const models = [
    {
      providerId: "@fungi",
      id: "trip",
      name: "Kimi K3",
      upstream: "moonshotai/kimi-k3",
    },
  ];
  const model = { providerId: "@fungi", modelId: "trip" };
  const chosen = { model: undefined, modelAfterChoice: false };
  const answered = {
    model: { provider: "openai", model: "moonshotai/kimi-k3" },
    modelAfterChoice: true,
  };
  expect(composerModel({ model, models }, chosen)).toMatchObject({
    name: "Kimi K3",
  });
  expect(composerModel({ model, models }, answered)).toMatchObject({
    name: "Kimi K3",
  });
  expect(composerModel({ model }, chosen)).not.toHaveProperty("name");
});

it("gives the composer the brain of the listed or answering model", () => {
  const models = [
    {
      providerId: "@fungi",
      id: "trip",
      name: "Kimi K3",
      upstream: "moonshotai/kimi-k3",
    },
  ];
  const model = { providerId: "@fungi", modelId: "trip" };
  const chosen = { model: undefined, modelAfterChoice: false };
  // The short id names no model until the host's list is read.
  expect(composerModel({ model }, chosen)).not.toHaveProperty("brain");
  expect(composerModel({ model, models }, chosen)).toMatchObject({ brain: 3 });
  expect(
    composerModel(
      {},
      {
        model: { provider: "openai", model: "gpt-6.3-astra" },
        modelAfterChoice: false,
      },
    ),
  ).toMatchObject({ brain: 4 });
});
