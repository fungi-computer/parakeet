import { parsePrompt, parsePromptAnswer } from "@fungi.computer/whistle/wire";
import {
  createWhistle,
  WhistleAgentAuthority,
  type WhistleInteraction,
} from "@fungi.computer/whistle";
import { type ModelPreference } from "@fungi.computer/session-wire/model-preference";
import { expect, it, vi } from "vitest";
import type { ModelAccountContext } from "../src/account-commands.js";
import { createParakeetInteractions } from "../src/commands/interactions.js";

it.each(["save", "read"])(
  "retries a failed model %s without repeating choices or successful work",
  async (failure) => {
    let preference: ModelPreference | null = null;
    let reads = 0;
    const writes: (ModelPreference | null)[] = [];
    const commands = createWhistle();
    const store = createParakeetInteractions();
    const detach = store.attach(commands.present);
    contributeAdmittedModelCommands(
      commands,
      {
        modelPreference: {
          read: () => {
            reads += 1;
            return failure === "read" && reads === 2
              ? Promise.reject(new Error("The model read failed."))
              : Promise.resolve(preference);
          },
          set: (next) => {
            writes.push(next);
            if (failure === "save" && writes.length === 1)
              return Promise.reject(new Error("The model save failed."));
            preference = next;
            return Promise.resolve();
          },
        },
      },
      {
        account,
        effectiveModel: () => Promise.resolve(null),
        sourceId: "retry-model",
        namespace: "session",
        models: ["Alpha", "Beta"].map((name) => ({
          providerId: "provider",
          providerName: "Provider",
          id: name,
          name,
          reasoning: ["high"],
        })),
        refreshModels: () => Promise.resolve([]),
      },
    );
    const running = commands.execute(
      { namespace: "session", id: "model" },
      { origin: "slash" },
    );
    try {
      for (const answer of ["provider", "1", "high"]) {
        await vi.waitFor(() => {
          expect(store.snapshot().open?.host.snapshot().prompt).toBeDefined();
        });
        const host = store.snapshot().open?.host;
        const prompt = host?.snapshot().prompt;
        if (host === undefined || prompt === undefined)
          throw new Error("The model question is missing.");
        host.answer(prompt.sequence, answer);
      }
      await vi.waitFor(() => {
        expect(store.snapshot().open?.host.snapshot().retryable).toBe(true);
      });
      store.snapshot().open?.host.retry();
      expect((await running).status).toBe("handled");
      const chosen = {
        providerId: "provider",
        modelId: "Beta",
        reasoning: "high",
      };
      expect(writes).toEqual(failure === "save" ? [chosen, chosen] : [chosen]);
      expect(reads).toBe(failure === "save" ? 2 : 3);
      expect(store.snapshot().open).toBeUndefined();
    } finally {
      store.close();
      await running;
      detach();
      commands.close();
    }
  },
);

const account: ModelAccountContext = {
  host: "local",
  scope: "user",
  policy: { loginAllowed: () => true },
  owner: {
    popularProviderIds: [],
    providers: () =>
      Promise.resolve([
        {
          id: "provider",
          name: "Provider",
          methods: [{ kind: "api_key", label: "API key" }],
        },
      ]),
    access: () =>
      Promise.resolve([
        { providerId: "provider", providerName: "Provider", type: "api_key" },
      ]),
    login: () =>
      Promise.reject(new Error("Configured provider should not sign in")),
    logout: () => Promise.reject(new Error("Model picker should not sign out")),
    status: () => Promise.resolve("Provider configured"),
  },
};
import { contributeModelCommands } from "../src/model-commands.js";

it("uses the host-admitted Agent list without a browser credential owner", async () => {
  const offered = [
    {
      providerId: "@fungi",
      providerName: "Fungi",
      id: "luna",
      name: "Luna",
      reasoning: [],
    },
  ];
  let live = offered;
  let preference: ModelPreference | null = null;
  const set = vi.fn((next: ModelPreference | null) => {
    preference = next;
    return Promise.resolve();
  });
  const refreshModels = vi.fn(() => Promise.resolve(live));
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read: () => Promise.resolve(preference), set } },
    {
      effectiveModel: () => Promise.resolve(null),
      sourceId: "host-agent-model",
      namespace: "session",
      models: offered,
      refreshModels,
    },
  );
  const answers = ["@fungi", "0"];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) =>
      Promise.resolve(parsePromptAnswer(prompt, answers.shift() ?? "")),
    notify: () => undefined,
  };
  try {
    expect(
      await commands.execute(
        { namespace: "session", id: "model" },
        { origin: "slash", interaction },
      ),
    ).toMatchObject({ status: "handled" });
    expect(set).toHaveBeenCalledExactlyOnceWith({
      providerId: "@fungi",
      modelId: "luna",
    });
    expect(refreshModels).toHaveBeenCalledExactlyOnceWith(
      interaction.signal,
      "@fungi",
    );
    live = [];
    const stale = await commands.execute(
      { namespace: "session", id: "model" },
      {
        origin: "agent",
        arguments: { providerId: "@fungi", modelId: "luna" },
      },
    );
    expect(stale).toMatchObject({ status: "failed" });
    expect(set).toHaveBeenCalledTimes(1);
  } finally {
    commands.close();
  }
});

it("accepts a named model that the list its command was built with does not hold yet", async () => {
  const set = vi.fn(() => Promise.resolve());
  const refreshModels = vi.fn(() =>
    Promise.resolve([
      {
        providerId: "provider",
        providerName: "Provider",
        id: "Zeta",
        name: "Zeta",
        reasoning: [],
      },
    ]),
  );
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read: () => Promise.resolve(null), set } },
    {
      account,
      effectiveModel: () => Promise.resolve(null),
      sourceId: "loading-named-model",
      namespace: "session",
      models: [],
      refreshModels,
    },
  );
  const choose = (modelId: string) =>
    commands.execute(
      { namespace: "session", id: "model" },
      { origin: "agent", arguments: { providerId: "provider", modelId } },
    );
  try {
    expect(await choose("Zeta")).toMatchObject({ status: "handled" });
    expect(refreshModels).toHaveBeenCalledExactlyOnceWith(
      expect.any(AbortSignal),
      "provider",
    );
    expect(set).toHaveBeenCalledExactlyOnceWith({
      providerId: "provider",
      modelId: "Zeta",
    });
    expect(await choose("Omega")).toMatchObject({ status: "failed" });
    expect(set).toHaveBeenCalledTimes(1);
  } finally {
    commands.close();
  }
});

it("opens a provider's models smartest first without pinning the most recently used one", async () => {
  let preference: ModelPreference | null = null;
  const commands = createWhistle();
  const owner = {
    modelPreference: {
      read: () => Promise.resolve(preference),
      set: (next: ModelPreference | null) => {
        preference = next;
        return Promise.resolve();
      },
    },
  };
  contributeAdmittedModelCommands(commands, owner, {
    account,
    effectiveModel: () => Promise.resolve(null),
    sourceId: "recent-models",
    namespace: "session",
    models: ["Alpha", "Zeta"].map((name) => ({
      providerId: "provider",
      providerName: "Provider",
      id: name,
      name,
      reasoning: [],
    })),
    refreshModels: () => Promise.resolve([]),
  });
  await commands.execute(
    { namespace: "session", id: "model" },
    {
      origin: "agent",
      arguments: { providerId: "provider", modelId: "Zeta" },
    },
  );
  await commands.execute(
    { namespace: "session", id: "model" },
    { origin: "agent", arguments: null },
  );
  let step = 0;
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    notify: () => undefined,
    prompt: (prompt) => {
      const choice = parsePrompt(prompt);
      if (choice.type !== "choice") throw new Error("Expected a picker");
      step += 1;
      if (step === 1)
        return Promise.resolve(parsePromptAnswer(prompt, "provider"));
      // A remembered model is not pinned: the smartest order stands, and
      // names break the tie between these unscored, undated models.
      const first = choice.options[0];
      if (first === undefined) throw new Error("Expected a provider model");
      expect(first.label).toBe("Alpha");
      expect(choice.current).toBeUndefined();
      return Promise.resolve(parsePromptAnswer(prompt, first.value));
    },
  };
  expect(
    await commands.execute(
      { namespace: "session", id: "model" },
      { origin: "slash", interaction },
    ),
  ).toMatchObject({ status: "handled" });
  expect(preference).toEqual({ providerId: "provider", modelId: "Alpha" });
});

it("uses one model owner for human and agent selection, inheritance and failures", async () => {
  let preference: ModelPreference | null = null;
  const read = vi.fn(() => Promise.resolve(preference));
  const set = vi.fn((next: ModelPreference | null) => {
    preference = next;
    return Promise.resolve();
  });
  const commands = createWhistle();
  const answers = ["provider", "0", "low"];
  const asked: string[] = [];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) => {
      asked.push(prompt.message);
      const answer = answers.shift();
      if (answer === undefined)
        throw new Error("Missing scripted prompt answer");
      return Promise.resolve(parsePromptAnswer(prompt, answer));
    },
    notify: () => undefined,
  };
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read, set } },
    {
      account,
      effectiveModel: () => Promise.resolve(null),
      sourceId: "session-owner",
      namespace: "session",
      models: [
        {
          providerId: "provider",
          providerName: "Provider",
          id: "model",
          name: "Model",
          reasoning: ["low"],
        },
      ],
      refreshModels: () =>
        Promise.reject(new Error("Configured provider should not refresh")),
    },
  );
  await expect(
    commands.execute(
      { namespace: "session", id: "model" },
      { origin: "slash", interaction },
    ),
  ).resolves.toMatchObject({ status: "handled" });
  expect(asked).toEqual([
    "Choose a provider",
    "Choose a model",
    "Thinking level for Model",
  ]);
  expect(set).toHaveBeenLastCalledWith({
    providerId: "provider",
    modelId: "model",
    reasoning: "low",
  });
  preference = null;
  set.mockClear();
  await expect(
    commands.execute(
      { namespace: "session", id: "model" },
      { origin: "agent" },
    ),
  ).resolves.toEqual({ status: "handled", result: null });
  const next = { providerId: "provider", modelId: "model", reasoning: "low" };
  await expect(
    commands.execute(
      { namespace: "session", id: "model" },
      { origin: "browser", arguments: next },
    ),
  ).resolves.toEqual({ status: "handled", result: next });
  expect(set).toHaveBeenCalledOnce();
  const invalid = await commands.execute(
    { namespace: "session", id: "model" },
    {
      origin: "agent",
      arguments: { ...next, reasoning: "high" },
    },
  );
  expect(invalid).toMatchObject({
    status: "failed",
    error: { code: "reasoning_unavailable" },
  });
  expect(set).toHaveBeenCalledOnce();
  await expect(
    commands.execute(
      { namespace: "session", id: "model" },
      { origin: "agent", arguments: null },
    ),
  ).resolves.toEqual({ status: "handled", result: null });
  expect(set).toHaveBeenLastCalledWith(null);
  set.mockRejectedValueOnce(new Error("Owner write failed"));
  await expect(
    commands.execute(
      { namespace: "session", id: "model" },
      { origin: "agent", arguments: next },
    ),
  ).resolves.toMatchObject({
    status: "failed",
    error: { message: "Owner write failed" },
  });
  expect(preference).toBeNull();
});

it("publishes model and thinking constraints without choosing a client widget", () => {
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    {
      modelPreference: {
        read: () => Promise.resolve(null),
        set: () => Promise.resolve(),
      },
    },
    {
      account,
      effectiveModel: () => Promise.resolve(null),
      sourceId: "session-owner",
      namespace: "session",
      models: [
        {
          providerId: "provider",
          providerName: "Provider",
          id: "model",
          name: "Model",
          reasoning: [],
        },
      ],
      refreshModels: () =>
        Promise.reject(new Error("Configured provider should not refresh")),
    },
  );
  expect(
    commands.snapshot().palette.map(({ title, category, description }) => ({
      title,
      category,
      description,
    })),
  ).toEqual([
    { title: "Model", category: "Settings", description: "Choose a model" },
    {
      title: "Thinking level",
      category: "Settings",
      description: "Choose a thinking level",
    },
  ]);
  expect(
    commands.snapshot().slash.find((row) => row.alias === "thinking")
      ?.consumesDraft,
  ).toBe(true);
  const action = commands.snapshot().agent[0]?.action;
  expect(action).not.toHaveProperty("presentation");
  expect(action?.inputSchema).toMatchObject({
    anyOf: [
      { type: "null" },
      {
        allOf: [
          expect.any(Object),
          {
            oneOf: [
              {
                properties: {
                  providerId: { const: "provider" },
                  modelId: { const: "model" },
                  reasoning: false,
                },
              },
            ],
          },
        ],
      },
    ],
  });
});

async function interactiveProviderFlow({
  answers,
  configured = [],
  loginFailure,
  refreshFailure,
  signal = new AbortController().signal,
  policy = account.policy,
  registry,
  catalog,
  refreshed,
  origin = "slash",
}: Readonly<{
  answers: readonly string[];
  configured?: readonly import("../src/account-commands.js").ProviderAccess[];
  loginFailure?: Error;
  refreshFailure?: Error;
  signal?: AbortSignal;
  policy?: ModelAccountContext["policy"];
  registry?: readonly import("../src/account-commands.js").LoginProvider[];
  catalog?: readonly import("../src/model-commands.js").SessionModelChoice[];
  refreshed?: readonly import("../src/model-commands.js").SessionModelChoice[];
  origin?: "slash" | "agent";
}>) {
  const prompts: import("@fungi.computer/whistle").WhistlePrompt[] = [];
  const remaining = [...answers];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal,
    prompt: (prompt) => {
      prompts.push(prompt);
      const answer = remaining.shift();
      if (answer === undefined)
        throw new Error(`Unexpected prompt: ${prompt.message}`);
      return Promise.resolve(parsePromptAnswer(prompt, answer));
    },
    notify: () => undefined,
  };
  const login = vi.fn<ModelAccountContext["owner"]["login"]>(
    async (request, flow) => {
      if (loginFailure) throw loginFailure;
      await flow.prompt({
        type: "text",
        message:
          request.method === "subscription"
            ? "Provider account code"
            : "DeepSeek API key",
        secret: true,
      });
    },
  );
  const set = vi.fn(() => Promise.resolve());
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read: () => Promise.resolve(null), set } },
    {
      effectiveModel: () => Promise.resolve(null),
      sourceId: "model-fixture",
      namespace: "session",
      account: {
        ...account,
        policy,
        owner: {
          ...account.owner,
          access: () => Promise.resolve(configured),
          providers: () =>
            Promise.resolve(
              registry ?? [
                {
                  id: "deepseek",
                  name: "DeepSeek",
                  methods: [{ kind: "api_key", label: "API key" }],
                },
              ],
            ),
          login,
        },
      },
      models: catalog ?? [
        {
          providerId: "deepseek",
          providerName: "DeepSeek",
          id: "chat",
          name: "Chat",
          reasoning: [],
        },
        {
          providerId: "ambient",
          providerName: "Ambient",
          id: "ambient-model",
          name: "Ambient model",
          reasoning: [],
        },
      ],
      refreshModels: () => {
        if (refreshFailure !== undefined) return Promise.reject(refreshFailure);
        return Promise.resolve(
          refreshed ?? [
            {
              providerId: "deepseek",
              providerName: "DeepSeek",
              id: "chat",
              name: "Chat",
              reasoning: [],
            },
            {
              providerId: "ambient",
              providerName: "Ambient",
              id: "ambient-model",
              name: "Ambient model",
              reasoning: [],
            },
          ],
        );
      },
    },
  );
  const result = await commands.execute(
    { namespace: "session", id: "model" },
    {
      origin,
      interaction,
    },
  );
  commands.close();
  return { prompts, login, set, result };
}

it("signs in an unsigned provider before offering only its models", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["deepseek", "fixture-key", "0"],
  });
  expect(flow.result.status).toBe("handled");
  expect(flow.prompts.map((prompt) => prompt.message)).toEqual([
    "Choose a provider",
    "DeepSeek API key",
    "Choose a model",
  ]);
  expect(flow.prompts[0]).toMatchObject({
    collapsedGroup: "More providers",
    options: [
      { value: "default", label: "Use Agent model" },
      { value: "deepseek", group: "More providers" },
    ],
  });
  expect(flow.prompts[2]).toMatchObject({
    options: [{ value: "0", label: "Chat" }],
  });
  expect(flow.login).toHaveBeenCalledOnce();
  expect(flow.set).toHaveBeenCalledWith({
    providerId: "deepseek",
    modelId: "chat",
  });
});

it("keeps a configured ambient provider selectable without inventing a login method", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["ambient", "0"],
    configured: [
      { providerId: "ambient", providerName: "Ambient", type: "api_key" },
    ],
  });
  expect(flow.result.status).toBe("handled");
  expect(flow.prompts[0]).toMatchObject({
    options: [
      { value: "default" },
      { value: "ambient", group: "Configured" },
      { value: "deepseek", group: "More providers" },
    ],
  });
  expect(flow.login).not.toHaveBeenCalled();
  expect(flow.set).toHaveBeenCalledWith({
    providerId: "ambient",
    modelId: "ambient-model",
  });
});

it("keeps the preference unchanged when provider sign-in fails", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["deepseek"],
    loginFailure: new Error("Provider refused sign-in"),
  });
  expect(flow.result).toMatchObject({
    status: "failed",
    error: { message: "Provider refused sign-in" },
  });
  expect(flow.prompts).toHaveLength(1);
  expect(flow.set).not.toHaveBeenCalled();
});

it("does not save a preference when provider sign-in is cancelled", async () => {
  const controller = new AbortController();
  const cancelled = new Error("Sign-in cancelled");
  controller.abort(cancelled);
  const flow = await interactiveProviderFlow({
    answers: ["deepseek"],
    signal: controller.signal,
    loginFailure: cancelled,
  });
  expect(flow.set).not.toHaveBeenCalled();
  expect(flow.prompts).toHaveLength(1);
  expect(flow.result.status).not.toBe("handled");
});

it("does not treat configured access as permission to offer a forbidden provider", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["default"],
    configured: [
      { providerId: "ambient", providerName: "Ambient", type: "api_key" },
    ],
    policy: { loginAllowed: () => false },
  });
  expect(flow.prompts[0]).toMatchObject({ options: [{ value: "default" }] });
  if (flow.prompts[0]?.type !== "choice")
    throw new Error("Expected provider picker");
  expect(flow.prompts[0].options).toHaveLength(1);
  expect(flow.login).not.toHaveBeenCalled();
  expect(flow.result.status).toBe("handled");
});

it("offers Fungi without a catalog, signs in once and uses the newly authenticated models", async () => {
  const commands = createWhistle();
  const set = vi.fn(() => Promise.resolve());
  let signedIn = false;
  const login = vi.fn(() => {
    signedIn = true;
    return Promise.resolve();
  });
  const refreshModels = vi.fn(() => {
    expect(signedIn).toBe(true);
    return Promise.resolve([
      {
        providerId: "fungi",
        providerName: "Fungi",
        id: "@fungi/luna",
        name: "Luna",
        reasoning: [],
      },
    ]);
  });
  const prompts: import("@fungi.computer/whistle").WhistlePrompt[] = [];
  const answers = ["fungi", "0"];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) => {
      prompts.push(prompt);
      const answer = answers.shift();
      if (answer === undefined) throw new Error("Unexpected prompt");
      return Promise.resolve(parsePromptAnswer(prompt, answer));
    },
    notify: () => undefined,
  };
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read: () => Promise.resolve(null), set } },
    {
      account: {
        ...account,
        owner: {
          ...account.owner,
          popularProviderIds: ["fungi", "openai"],
          providers: () =>
            Promise.resolve([
              {
                id: "fungi",
                name: "Fungi",
                methods: [{ kind: "subscription", label: "Sign in to Fungi" }],
              },
            ]),
          access: () =>
            Promise.resolve([
              { providerId: "openai", providerName: "OpenAI", type: "api_key" },
            ]),
          login,
        },
      },
      effectiveModel: () => Promise.resolve(null),
      sourceId: "fungi-fixture",
      namespace: "session",
      models: [
        {
          providerId: "openai",
          providerName: "OpenAI",
          id: "external",
          name: "External",
          reasoning: [],
        },
      ],
      refreshModels,
    },
  );
  try {
    expect(refreshModels).not.toHaveBeenCalled();
    await expect(
      commands.execute(
        { namespace: "session", id: "model" },
        { origin: "slash", interaction },
      ),
    ).resolves.toMatchObject({ status: "handled" });
    expect(prompts[0]).toMatchObject({
      options: [
        { value: "default" },
        { value: "openai", group: "Configured" },
        { value: "fungi", group: "Popular" },
      ],
    });
    expect(prompts[1]).toMatchObject({
      options: [{ value: "0", label: "Luna" }],
    });
    expect(login).toHaveBeenCalledExactlyOnceWith(
      { providerId: "fungi", method: "subscription" },
      interaction,
    );
    expect(refreshModels).toHaveBeenCalledExactlyOnceWith(
      interaction.signal,
      "fungi",
    );
    expect(set).toHaveBeenCalledExactlyOnceWith({
      providerId: "fungi",
      modelId: "@fungi/luna",
    });
  } finally {
    commands.close();
  }
});

it("reports a post-login catalog failure without choosing another provider", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["deepseek", "fixture-key"],
    refreshFailure: new Error("Provider catalog is unreachable"),
  });
  expect(flow.result).toMatchObject({
    status: "failed",
    error: { message: "Provider catalog is unreachable" },
  });
  expect(flow.login).toHaveBeenCalledOnce();
  expect(flow.set).not.toHaveBeenCalled();
});

it("marks the current provider, model and thinking level as current in each picker", async () => {
  let preference: ModelPreference | null = {
    providerId: "provider",
    modelId: "Zeta",
    reasoning: "high",
  };
  const commands = createWhistle();
  const choices: Extract<ReturnType<typeof parsePrompt>, { type: "choice" }>[] =
    [];
  const answers = ["provider", "1", "high"];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) => {
      const parsed = parsePrompt(prompt);
      if (parsed.type !== "choice") throw new Error("Expected a picker");
      choices.push(parsed);
      return Promise.resolve(parsePromptAnswer(prompt, answers.shift() ?? ""));
    },
    notify: () => undefined,
  };
  contributeAdmittedModelCommands(
    commands,
    {
      modelPreference: {
        read: () => Promise.resolve(preference),
        set: (next) => {
          preference = next;
          return Promise.resolve();
        },
      },
    },
    {
      account,
      effectiveModel: () => Promise.resolve(null),
      sourceId: "current-marks",
      namespace: "session",
      models: ["Alpha", "Zeta"].map((name) => ({
        providerId: "provider",
        providerName: "Provider",
        id: name,
        name,
        reasoning: ["low", "high"],
      })),
      refreshModels: () => Promise.resolve([]),
    },
  );
  await commands.execute(
    { namespace: "session", id: "model" },
    { origin: "slash", interaction },
  );
  const [providers, models, thinking] = choices;
  expect(providers).toMatchObject({
    message: "Choose a provider",
    current: "provider",
  });
  // Unscored, undated models sort by name; the current one is not pinned first.
  expect(models).toMatchObject({ message: "Choose a model", current: "1" });
  expect(models?.options[1]?.label).toBe("Zeta");
  expect(thinking).toMatchObject({ current: "high" });
  expect(JSON.stringify(choices)).not.toContain("(current)");
});

it("thinking uses the effective inherited model when the session has no override", async () => {
  let preference: ModelPreference | null = null;
  const set = vi.fn((next: ModelPreference | null) => {
    preference = next;
    return Promise.resolve();
  });
  const effectiveModel = vi.fn(() =>
    Promise.resolve({
      providerId: "provider",
      modelId: "Zeta",
      reasoning: "medium" as const,
    }),
  );
  const prompts: ReturnType<typeof parsePrompt>[] = [];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) => {
      prompts.push(parsePrompt(prompt));
      return Promise.resolve(parsePromptAnswer(prompt, "high"));
    },
    notify: () => undefined,
  };
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    {
      modelPreference: { read: () => Promise.resolve(preference), set },
    },
    {
      sourceId: "inherited-thinking",
      namespace: "session",
      models: [
        {
          providerId: "provider",
          providerName: "Provider",
          id: "Zeta",
          name: "Zeta",
          reasoning: ["medium", "high"],
        },
      ],
      refreshModels: () => Promise.resolve([]),
      effectiveModel,
    },
  );
  try {
    const result = await commands.execute(
      { namespace: "session", id: "thinking" },
      { origin: "slash", interaction },
    );
    expect(result.status).toBe("handled");
    expect(effectiveModel).toHaveBeenCalledOnce();
    expect(prompts).toMatchObject([
      { message: "Thinking level for Zeta", current: "medium" },
    ]);
    expect(set).toHaveBeenCalledWith({
      providerId: "provider",
      modelId: "Zeta",
      reasoning: "high",
    });
  } finally {
    commands.close();
  }
});

it("thinking reads the live catalog when its command predates the model list", async () => {
  const set = vi.fn(() => Promise.resolve());
  const refreshModels = vi.fn(() =>
    Promise.resolve([
      {
        providerId: "provider",
        providerName: "Provider",
        id: "Zeta",
        name: "Zeta",
        reasoning: ["high" as const],
      },
    ]),
  );
  const prompts: ReturnType<typeof parsePrompt>[] = [];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) => {
      prompts.push(parsePrompt(prompt));
      return Promise.resolve(parsePromptAnswer(prompt, "high"));
    },
    notify: () => undefined,
  };
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read: () => Promise.resolve(null), set } },
    {
      sourceId: "loading-thinking",
      namespace: "session",
      models: [],
      refreshModels,
      effectiveModel: () =>
        Promise.resolve({ providerId: "provider", modelId: "Zeta" }),
    },
  );
  try {
    const result = await commands.execute(
      { namespace: "session", id: "thinking" },
      { origin: "slash", interaction },
    );
    expect(result.status).toBe("handled");
    expect(refreshModels).toHaveBeenCalledExactlyOnceWith(
      interaction.signal,
      "provider",
    );
    expect(prompts).toMatchObject([{ message: "Thinking level for Zeta" }]);
    expect(set).toHaveBeenCalledWith({
      providerId: "provider",
      modelId: "Zeta",
      reasoning: "high",
    });
  } finally {
    commands.close();
  }
});

it("model offers a catalog-only provider when its command predates the model list", async () => {
  const prompts: ReturnType<typeof parsePrompt>[] = [];
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    prompt: (prompt) => {
      prompts.push(parsePrompt(prompt));
      return Promise.resolve(
        parsePromptAnswer(prompt, prompts.length === 1 ? "custom" : "0"),
      );
    },
    notify: () => undefined,
  };
  const set = vi.fn(() => Promise.resolve());
  const commands = createWhistle();
  contributeAdmittedModelCommands(
    commands,
    { modelPreference: { read: () => Promise.resolve(null), set } },
    {
      account: {
        ...account,
        owner: {
          ...account.owner,
          access: () =>
            Promise.resolve([
              { providerId: "custom", providerName: "Custom", type: "api_key" },
            ]),
        },
      },
      sourceId: "loading-model",
      namespace: "session",
      models: [],
      refreshModels: () =>
        Promise.resolve([
          {
            providerId: "custom",
            providerName: "Custom",
            id: "Zeta",
            name: "Zeta",
            reasoning: [],
          },
        ]),
      effectiveModel: () => Promise.resolve(null),
    },
  );
  try {
    const result = await commands.execute(
      { namespace: "session", id: "model" },
      { origin: "slash", interaction },
    );
    expect(result.status).toBe("handled");
    expect(prompts).toMatchObject([
      { message: "Choose a provider" },
      { message: "Choose a model" },
    ]);
    expect(set).toHaveBeenCalledWith({
      providerId: "custom",
      modelId: "Zeta",
    });
  } finally {
    commands.close();
  }
});

it.each(["saved", "inherited"])(
  "keeps the %s hosted model within the limit and sorts smartest first, unknowns by name",
  async (source) => {
    const commands = createWhistle();
    const providerId = "@fungi";
    const current = { providerId, modelId: "openai/gpt-4o" };
    const models = [
      ["z", "Zulu"],
      ["a", "Alpha"],
      ["openai/gpt-5.4", "GPT-5.4"],
      ["openai/gpt-6-sol", "GPT-6 Sol"],
      ["openai/gpt-6-luna", "GPT-6 Luna"],
      ...Array.from({ length: 255 }, (_, i) => [
        "extra" + String(i),
        "Zzz" + String(i),
      ]),
      [current.modelId, "GPT-4o"],
    ].map(([id = "", name = ""]) => ({
      providerId,
      providerName: "Fungi",
      id,
      name,
      reasoning: [],
    }));
    contributeAdmittedModelCommands(
      commands,
      {
        modelPreference: {
          read: () => Promise.resolve(source === "saved" ? current : null),
          set: () => Promise.resolve(),
        },
      },
      {
        sourceId: "host-order",
        namespace: "session",
        models,
        refreshModels: () => Promise.resolve(models),
        effectiveModel: () =>
          Promise.resolve(source === "inherited" ? current : null),
      },
    );
    let selected: string | undefined;
    let labels: string[] = [];
    const interaction: WhistleInteraction = {
      run: (operation) => operation(),
      signal: new AbortController().signal,
      notify: () => undefined,
      prompt: (prompt) => {
        const choice = parsePrompt(prompt);
        if (choice.type !== "choice") throw new Error("Expected a picker");
        if (choice.message === "Choose a provider")
          return Promise.resolve(parsePromptAnswer(prompt, providerId));
        selected = choice.current;
        labels = choice.options.map((option) => option.label);
        return Promise.resolve(parsePromptAnswer(prompt, "0"));
      },
    };
    try {
      await commands.execute(
        { namespace: "session", id: "model" },
        { origin: "slash", interaction },
      );
      // Brains first: hosted Sol is Giga with no score, then Luna. The rest
      // follow newest, then by name.
      expect(labels.slice(0, 6)).toEqual([
        "GPT-6 Sol",
        "GPT-6 Luna",
        "GPT-5.4",
        "GPT-4o",
        "Alpha",
        "Zulu",
      ]);
      expect(labels[Number(selected)]).toBe("GPT-4o");
      expect(labels).toHaveLength(255);
    } finally {
      commands.close();
    }
  },
);

it("offers each model's cost and brain marks, unscored models no brain, and every sort's rank", async () => {
  const commands = createWhistle();
  const models = [
    ["openai", "gpt-6.2-sol", "Sol", 5, 25],
    ["openai", "gpt-6-luna", "Luna", 0.25, 2],
    ["openai", "gpt-4o", "Four", 2.5, 10],
  ].map(([providerId, id, name, input, output]) => ({
    providerId: String(providerId),
    providerName: "OpenAI",
    id: String(id),
    name: String(name),
    reasoning: [] as const,
    cost: { input: Number(input), output: Number(output) },
    ...(id === "gpt-4o" && { open: true, recommended: true }),
  }));
  contributeAdmittedModelCommands(
    commands,
    {
      modelPreference: {
        read: () => Promise.resolve(null),
        set: () => Promise.resolve(),
      },
    },
    {
      sourceId: "marks",
      namespace: "session",
      models,
      refreshModels: () => Promise.resolve(models),
      effectiveModel: () => Promise.resolve(null),
    },
  );
  let picker: ReturnType<typeof parsePrompt> | undefined;
  const interaction: WhistleInteraction = {
    run: (operation) => operation(),
    signal: new AbortController().signal,
    notify: () => undefined,
    prompt: (prompt) => {
      const choice = parsePrompt(prompt);
      if (choice.type !== "choice") throw new Error("Expected a picker");
      if (choice.message === "Choose a provider")
        return Promise.resolve(parsePromptAnswer(prompt, "openai"));
      picker = choice;
      return Promise.resolve(parsePromptAnswer(prompt, "0"));
    },
  };
  await commands.execute(
    { namespace: "session", id: "model" },
    { origin: "slash", interaction },
  );
  if (picker?.type !== "choice") throw new Error("Expected the model picker");
  expect(picker.sorts?.map((sort) => sort.label)).toEqual([
    "Smartest",
    "Newest",
    "Cheapest",
  ]);
  // A recommended model leads every order.
  expect(picker.options.map((option) => option.label)).toEqual([
    "Four",
    "Sol",
    "Luna",
  ]);
  const [four, sol, luna] = picker.options;
  expect(four?.tags).toEqual(["Open", "Recommended"]);
  expect(sol?.tags).toBeUndefined();
  // Sol: $4 + $5 = $9 a job (3), a Giga brain. Luna: $0.60 (1), a Full brain.
  expect(sol?.marks?.cost?.level).toBe(3);
  expect(sol?.marks?.smarts?.level).toBe(3);
  expect(sol?.marks?.cost?.label).toContain(
    "$5 in, $25 out per million tokens",
  );
  expect(sol?.marks?.smarts?.label).toMatch(
    /^Giga brain, level 3 of 4\. Scores 53\.8 on the Artificial Analysis/u,
  );
  expect(luna?.marks).toMatchObject({
    cost: { level: 1 },
    smarts: { level: 2 },
  });
  // GPT-4o has no published score: a cost mark, never a guessed brain.
  expect(four?.marks?.cost?.level).toBe(2);
  expect(four?.marks?.smarts).toBeUndefined();
  expect(picker.options.map((option) => option.ranks?.cheapest)).toEqual([
    0, 2, 1,
  ]);
  expect(picker.options.map((option) => option.ranks?.newest)).toEqual([
    0, 1, 2,
  ]);
});

// The model owner in these fixtures has no human-only handles. Its admission
// belongs to this trusted host fixture, separately from the command catalog.
function contributeAdmittedModelCommands(
  ...parameters: Parameters<typeof contributeModelCommands>
) {
  const [runtime, owner, options] = parameters;
  const authority = new WhistleAgentAuthority("automatic");
  return contributeModelCommands(
    {
      contribute: (contribution) =>
        runtime.contribute({ ...contribution, agentAuthority: authority }),
    },
    owner,
    options,
  );
}

const refusedOpenAI = {
  providerId: "openai",
  providerName: "OpenAI",
  type: "oauth",
  reauthenticate: true,
} as const;
const openAIRegistry = [
  {
    id: "openai",
    name: "OpenAI",
    methods: [
      { kind: "api_key", label: "API key" },
      { kind: "subscription", label: "Sign in with ChatGPT" },
    ],
  },
] as const;
const recoveredModels = [
  {
    providerId: "openai",
    providerName: "OpenAI",
    id: "recovered",
    name: "Recovered model",
    reasoning: [],
  },
] as const;

it("keeps a refused provider visible without a catalog and opens its subscription sign-in directly", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["openai", "fixture-account-code", "0"],
    configured: [refusedOpenAI],
    registry: openAIRegistry,
    catalog: [],
    refreshed: recoveredModels,
  });
  expect(flow.prompts[0]).toMatchObject({
    options: [
      { value: "default" },
      { value: "openai", group: "Sign in again", description: "Subscription" },
    ],
  });
  expect(flow.prompts.map((prompt) => prompt.message)).toEqual([
    "Choose a provider",
    "Provider account code",
    "Choose a model",
  ]);
  expect(flow.login).toHaveBeenCalledExactlyOnceWith(
    { providerId: "openai", method: "subscription" },
    expect.anything(),
  );
  expect(flow.result.status).toBe("handled");
  expect(flow.set).toHaveBeenCalledExactlyOnceWith({
    providerId: "openai",
    modelId: "recovered",
  });
});

it("an Agent cannot trigger subscription sign-in through the model picker", async () => {
  const flow = await interactiveProviderFlow({
    answers: [],
    configured: [refusedOpenAI],
    registry: openAIRegistry,
    catalog: [],
    refreshed: recoveredModels,
    origin: "agent",
  });
  expect(flow.prompts).toHaveLength(0);
  expect(flow.login).not.toHaveBeenCalled();
  expect(flow.set).not.toHaveBeenCalled();
});

it("a refused provider's failed sign-in cannot save a model preference", async () => {
  const flow = await interactiveProviderFlow({
    answers: ["openai"],
    configured: [refusedOpenAI],
    registry: openAIRegistry,
    catalog: [],
    refreshed: recoveredModels,
    loginFailure: new Error("Sign-in refused by the fixture"),
  });
  expect(flow.login).toHaveBeenCalledExactlyOnceWith(
    { providerId: "openai", method: "subscription" },
    expect.anything(),
  );
  expect(flow.set).not.toHaveBeenCalled();
  expect(flow.result).toMatchObject({
    status: "failed",
    error: { message: "Sign-in refused by the fixture" },
  });
});

it("loads the models of a provider signed in after the chat opened", async () => {
  const saved: (ModelPreference | null)[] = [];
  const commands = createWhistle();
  const store = createParakeetInteractions();
  const detach = store.attach(commands.present);
  contributeAdmittedModelCommands(
    commands,
    {
      modelPreference: {
        read: () => Promise.resolve(saved.at(-1) ?? null),
        set: (next) => {
          saved.push(next);
          return Promise.resolve();
        },
      },
    },
    {
      account: {
        ...account,
        owner: {
          ...account.owner,
          providers: () =>
            Promise.resolve([
              {
                id: "openai",
                name: "OpenAI",
                methods: [{ kind: "subscription", label: "Sign in" }],
              },
            ]),
          access: () =>
            Promise.resolve([
              { providerId: "openai", providerName: "OpenAI", type: "oauth" },
            ]),
        },
      },
      effectiveModel: () => Promise.resolve(null),
      sourceId: "late-sign-in",
      namespace: "session",
      models: [],
      refreshModels: () =>
        Promise.resolve([
          {
            providerId: "openai",
            providerName: "OpenAI",
            id: "gpt-6.2-sol",
            name: "Sol",
            reasoning: [],
          },
        ]),
    },
  );
  const running = commands.execute(
    { namespace: "session", id: "model" },
    { origin: "slash" },
  );
  try {
    for (const [question, answer] of [
      ["Choose a provider", "openai"],
      ["Choose a model", "0"],
    ] as const) {
      await vi.waitFor(() => {
        expect(
          store.snapshot().open?.host.snapshot().prompt?.request.message,
        ).toBe(question);
      });
      const host = store.snapshot().open?.host;
      const prompt = host?.snapshot().prompt;
      if (host === undefined || prompt === undefined)
        throw new Error("The model question is missing.");
      host.answer(prompt.sequence, answer);
    }
    expect((await running).status).toBe("handled");
    expect(saved).toEqual([{ providerId: "openai", modelId: "gpt-6.2-sol" }]);
  } finally {
    store.close();
    await running;
    detach();
    commands.close();
  }
});

it("names a provider whose models did not load and keeps the others selectable", async () => {
  const saved: (ModelPreference | null)[] = [];
  const commands = createWhistle();
  const store = createParakeetInteractions();
  const detach = store.attach(commands.present);
  const sol = {
    providerId: "openai",
    providerName: "OpenAI",
    id: "gpt-6.2-sol",
    name: "Sol",
    reasoning: [],
  };
  contributeAdmittedModelCommands(
    commands,
    {
      modelPreference: {
        read: () => Promise.resolve(saved.at(-1) ?? null),
        set: (next) => {
          saved.push(next);
          return Promise.resolve();
        },
      },
    },
    {
      account: {
        ...account,
        owner: {
          ...account.owner,
          providers: () =>
            Promise.resolve(
              [
                { id: "fungi", name: "Fungi" },
                { id: "openai", name: "OpenAI" },
              ].map((provider) => ({
                ...provider,
                methods: [{ kind: "subscription", label: "Sign in" }],
              })),
            ),
          access: () =>
            Promise.resolve([
              { providerId: "fungi", providerName: "Fungi", type: "oauth" },
              { providerId: "openai", providerName: "OpenAI", type: "oauth" },
            ]),
        },
      },
      effectiveModel: () => Promise.resolve(null),
      sourceId: "unreachable-provider",
      namespace: "session",
      models: [sol],
      failures: [{ providerId: "fungi", message: "Fungi is unreachable." }],
      refreshModels: (_signal, providerId) =>
        providerId === "fungi"
          ? Promise.reject(new Error("Fungi is unreachable."))
          : Promise.resolve([sol]),
    },
  );
  const ask = async (message: string) => {
    await vi.waitFor(() => {
      expect(store.snapshot().open?.host.snapshot().prompt?.request).toEqual(
        expect.objectContaining({ message }),
      );
    });
    const host = store.snapshot().open?.host;
    const prompt = host?.snapshot().prompt;
    if (host === undefined || prompt === undefined)
      throw new Error("The model question is missing.");
    return {
      request: prompt.request,
      answer: (value: string) => {
        host.answer(prompt.sequence, value);
      },
    };
  };
  const model = { namespace: "session", id: "model" };
  const running = commands.execute(model, { origin: "slash" });
  try {
    const providers = await ask("Choose a provider");
    const { request } = providers;
    if (request.type !== "choice") throw new Error("Expected a choice");
    const described = new Map(
      request.options.map(({ value, description }) => [value, description]),
    );
    expect(described.get("fungi")).toBe("Fungi account · Models did not load");
    expect(described.get("openai")).toBe("Subscription");
    providers.answer("openai");
    (await ask("Choose a model")).answer("0");
    expect((await running).status).toBe("handled");
    expect(saved).toEqual([{ providerId: "openai", modelId: "gpt-6.2-sol" }]);
    // Choosing the broken one says why, not only that it has no models.
    const refused = commands.execute(model, { origin: "slash" });
    (await ask("Choose a provider")).answer("fungi");
    await vi.waitFor(() => {
      expect(JSON.stringify(store.snapshot().open?.host.snapshot())).toContain(
        "Fungi is unreachable.",
      );
    });
    store.close();
    expect((await refused).status).toBe("failed");
  } finally {
    store.close();
    detach();
    commands.close();
  }
});
