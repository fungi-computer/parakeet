import { expect, it } from "vitest";
import { providerChoices } from "../src/provider-choices.js";
import type { LoginProvider, ProviderAccess } from "../src/account-commands.js";

const popular = [
  "fungi",
  "openai",
  "anthropic",
  "deepseek",
  "kimi-coding",
  "openrouter",
];
const providers: readonly LoginProvider[] = [
  { id: "zeta", name: "Zeta", methods: [] },
  {
    id: "deepseek",
    name: "DeepSeek",
    methods: [{ kind: "api_key", label: "API key" }],
  },
  {
    id: "openai",
    name: "OpenAI",
    methods: [{ kind: "subscription", label: "Sign in with ChatGPT" }],
  },
  { id: "kimi-coding", name: "Kimi For Coding", methods: [] },
  { id: "alpha", name: "Alpha", methods: [] },
  { id: "fungi", name: "Fungi", methods: [] },
];
const access: readonly ProviderAccess[] = [
  { providerId: "zeta", providerName: "Zeta", type: "api_key", verified: true },
  {
    providerId: "alpha",
    providerName: "Alpha",
    type: "api_key",
    verified: true,
  },
  { providerId: "openai", providerName: "OpenAI", type: "oauth" },
];
it("orders signed-in providers by popularity then name, and retains Pi's labels", () => {
  expect(
    providerChoices(providers, access, popular).map(
      ({ value, label, group }) => ({ value, label, group }),
    ),
  ).toEqual([
    { value: "openai", label: "OpenAI", group: "Signed in" },
    { value: "alpha", label: "Alpha", group: "Signed in" },
    { value: "zeta", label: "Zeta", group: "Signed in" },
    { value: "fungi", label: "Fungi", group: "Popular" },
    { value: "deepseek", label: "DeepSeek", group: "Popular" },
    { value: "kimi-coding", label: "Kimi For Coding", group: "Popular" },
  ]);
});
it("shows signed-in providers before popular providers on the model screen", () => {
  const rows = providerChoices([...providers, ...providers], access, popular);
  expect(rows.map((row) => [row.value, row.group])).toEqual([
    ["openai", "Signed in"],
    ["alpha", "Signed in"],
    ["zeta", "Signed in"],
    ["fungi", "Popular"],
    ["deepseek", "Popular"],
    ["kimi-coding", "Popular"],
  ]);
  expect(rows.find((row) => row.value === "zeta")?.description).toBe("API key");
});

it("keeps configured Fungi first in Signed in", () => {
  const rows = providerChoices(
    providers,
    [...access, { providerId: "fungi", providerName: "Fungi", type: "oauth" }],
    popular,
  );
  expect(rows[0]).toMatchObject({ value: "fungi", group: "Signed in" });
});

it("FTUX API-key descriptions contain only the selected method", () => {
  const mixed: readonly LoginProvider[] = [
    {
      id: "openai",
      name: "OpenAI",
      methods: [
        { kind: "api_key", label: "API key" },
        { kind: "subscription", label: "ChatGPT" },
      ],
    },
  ];
  expect(providerChoices(mixed, [], popular, "api_key")[0]?.description).toBe(
    "API key",
  );
  expect(
    providerChoices(mixed, [], popular, "subscription")[0]?.description,
  ).toBe("Subscription");
  expect(providerChoices(mixed, [], popular)[0]?.description).toBe(
    "API key or Subscription",
  );
});

it("only labels an API key Signed in when the owner verified it", () => {
  const keys: ProviderAccess[] = [
    { providerId: "alpha", providerName: "Alpha", type: "api_key" },
    {
      providerId: "zeta",
      providerName: "Zeta",
      type: "api_key",
      verified: true,
    },
  ];
  const rows = providerChoices(providers, keys, popular);
  expect(rows.find((row) => row.value === "alpha")?.group).toBe("Configured");
  expect(rows.find((row) => row.value === "zeta")?.group).toBe("Signed in");
});

it("a refused subscription stays visible as Sign in again and names the saved method", () => {
  const rows = providerChoices(
    [
      {
        id: "anthropic",
        name: "Anthropic",
        methods: [{ kind: "api_key", label: "API key" }],
      },
    ],
    [
      {
        providerId: "anthropic",
        providerName: "Anthropic",
        type: "oauth",
        reauthenticate: true,
      },
    ],
    popular,
  );
  expect(rows).toEqual([
    {
      value: "anthropic",
      label: "Anthropic",
      group: "Sign in again",
      description: "Subscription",
    },
  ]);
});
