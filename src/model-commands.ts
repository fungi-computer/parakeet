import {
  costLevel,
  brainLevel,
  brainNames,
  jobCost,
  type BrainLevel,
  type CostLevel,
  modelScore,
  modelScoreSource,
  modelSortOrder,
  modelSorts,
  providerOrder,
  typicalJob,
} from "@fungi.computer/shiitake/model-list";
import { modelPreferenceJsonSchema } from "@fungi.computer/shiitake/model-preference";
import {
  parseModelPreference,
  type ModelPreference,
} from "@fungi.computer/session-wire/model-preference";

import type { AgentModelList } from "@fungi.computer/shiitake/model-list";
import {
  WhistleActionError,
  type WhistleAvailability,
  type WhistleExecutionInput,
  type WhistleInteraction,
  type WhistleRuntime,
  type WhistleContribution,
  type WhistlePromptOption,
} from "@fungi.computer/whistle";
import { z } from "zod";
import {
  loginRegistry,
  signInProvider,
  type LoginProvider,
  type ModelAccountContext,
} from "./account-commands.js";
import { providerChoices } from "./provider-choices.js";

/** The TUI and Grove render the same secret-free host projection. */
export type SessionModelChoice = Readonly<AgentModelList[number]>;

export type ModelPreferenceOwner = Readonly<{
  modelPreference: Readonly<{
    read: () => Promise<ModelPreference | null>;
    set: (preference: ModelPreference | null) => Promise<void>;
  }>;
}>;

/** A provider whose model list did not load, with the reason to show. */
export type SessionModelFailure = Readonly<{
  /** Provider the list belongs to. */
  providerId: string;
  /** Plain sentence shown when that provider is chosen. */
  message: string;
}>;

/** Contribution identity, catalog and optional local model-picker presentation. */
export type SessionModelCommandOptions = Readonly<{
  /** Local credential owner; hosted Agents offer only their admitted catalog. */
  account?: ModelAccountContext;
  /** Host source that owns the contribution lease. */
  sourceId: string;
  /** Namespace for the semantic model command. */
  namespace: string;
  /** Catalog used to describe and validate explicit selections. */
  models: readonly SessionModelChoice[];
  /** Providers whose models are missing from `models` because loading failed. */
  failures?: readonly SessionModelFailure[];
  /**
   * Read the live catalog, after a provider sign-in or for a provider that has
   * no models yet. Reject with its reason when that provider's list failed.
   */
  refreshModels: (
    signal: AbortSignal,
    providerId?: string,
  ) => Promise<readonly SessionModelChoice[]>;
  /** Resolve the active selection through the host runtime, including inheritance. */
  effectiveModel: (signal: AbortSignal) => Promise<ModelPreference | null>;
  /** Notify the host after a successful preference write so its readout refreshes. */
  onModelChanged?: () => void;
  /** Current semantic availability, checked again before dispatch. */
  availability?: () => WhistleAvailability;
}>;

const defaultChoice = "default";

const sortLabels = {
  smartest: "Smartest",
  newest: "Newest",
  cheapest: "Cheapest",
} as const;

/** Whole dollars from ten up; cents below, without trailing zeros. */
const dollars = (usd: number) =>
  usd >= 10
    ? `$${String(Math.round(usd))}`
    : `$${String(Number(usd.toFixed(2)))}`;

type OptionMark<Level> = Readonly<{ level: Level; label: string }>;
type OptionMarks = {
  cost?: OptionMark<CostLevel>;
  smarts?: OptionMark<BrainLevel>;
};
type ModelOption = {
  value: string;
  label: string;
  ranks: Record<string, number>;
  marks?: OptionMarks;
  tags?: string[];
};

/** Cost and brain marks, with the exact figures behind them. */
function modelMarks(model: SessionModelChoice) {
  const marks: OptionMarks = {};
  const usd = jobCost(model);
  const cost = costLevel(usd);
  if (cost !== undefined && usd !== undefined && model.cost !== undefined)
    marks.cost = {
      level: cost,
      label: `Cost ${String(cost)} of 3: about ${dollars(usd)} for a typical job of ${String(typicalJob.inputTokens / 1000)}k tokens in and ${String(typicalJob.outputTokens / 1000)}k out (${dollars(model.cost.input)} in, ${dollars(model.cost.output)} out per million tokens)`,
    };
  const level = brainLevel(model);
  if (level !== undefined) {
    const score = modelScore(model);
    const name = `${brainNames[level]}, level ${String(level)} of 4`;
    marks.smarts = {
      level,
      // A level we named ourselves is not the index's claim; the score is.
      label:
        score === undefined
          ? name
          : `${name}. Scores ${String(score)} on the Artificial Analysis Intelligence Index, as of ${modelScoreSource.asOf}`,
    };
  }
  return marks;
}

/** Options in the smartest order, each ranked under every sort the picker offers. */
function modelOptions(smartest: readonly SessionModelChoice[]) {
  const orders = modelSorts.map((sort) => ({
    sort,
    order: [...smartest].sort(modelSortOrder(sort)),
  }));
  return smartest.map((model, index): WhistlePromptOption => {
    const option: ModelOption = {
      value: String(index),
      label: model.name,
      ranks: Object.fromEntries(
        orders.map(({ sort, order }) => [sort, order.indexOf(model)]),
      ),
    };
    const marks = modelMarks(model);
    if (Object.keys(marks).length > 0) option.marks = marks;
    const tags = [
      ...(model.open === true ? ["Open"] : []),
      ...(model.recommended === true ? ["Recommended"] : []),
    ];
    if (tags.length > 0) option.tags = tags;
    return option;
  });
}

// Session-local picker memory survives contribution refreshes, not the owner.
const recentModels = new WeakMap<
  ModelPreferenceOwner["modelPreference"]["read"],
  Map<string, ModelPreference>
>();
/** Private memory ceiling, independent of how many models a provider offers. */
const maximumRememberedProviders = 256;

async function chooseReasoning(
  interaction: WhistleInteraction,
  model: SessionModelChoice,
  current: ModelPreference["reasoning"],
) {
  if (model.reasoning.length === 0) return undefined;
  const answer = await interaction.prompt({
    type: "choice",
    message: `Thinking level for ${model.name}`,
    summary: "How long the model thinks before it answers.",
    current: current ?? defaultChoice,
    options: [
      { value: defaultChoice, label: "Model default" },
      ...model.reasoning.map((level) => ({ value: level, label: level })),
    ],
  });
  return model.reasoning.find((level) => level === answer);
}

/** Leave one Whistle option for inheriting the Agent model. */
const maximumModelOptions = 255;

async function chooseProviderModels(
  interaction: WhistleInteraction,
  models: readonly SessionModelChoice[],
  account: ModelAccountContext | undefined,
  refreshModels: SessionModelCommandOptions["refreshModels"],
  currentProviderId: string | undefined,
  failures: readonly SessionModelFailure[],
) {
  if (account === undefined) {
    const providers = [
      ...new Map(models.map((model) => [model.providerId, model.providerName])),
    ]
      .map(([id, name]) => ({ id, name }))
      .sort(providerOrder(new Set()))
      .slice(0, maximumModelOptions);
    const providerId = await interaction.prompt({
      type: "choice",
      message: "Choose a provider",
      summary: "Or follow the Agent's own model.",
      current: currentProviderId ?? defaultChoice,
      options: [
        { value: defaultChoice, label: "Use Agent model" },
        ...providers.map(({ id: value, name: label }) => ({ value, label })),
      ],
    });
    if (providerId === defaultChoice) return null;
    const offered = (
      await interaction.run(() => refreshModels(interaction.signal, providerId))
    ).filter((model) => model.providerId === providerId);
    if (offered.length === 0)
      throw new WhistleActionError(
        "model_unavailable",
        "That provider has no available models. Retry /model.",
      );
    return { providerId, models: offered };
  }
  const { owner } = account;
  const [access, registry] = await Promise.all([
    owner.access(interaction.signal),
    owner
      .providers(interaction.signal)
      .then((providers) => loginRegistry(providers, account)),
  ]);
  // The default is discoverable before its authenticated catalog exists.
  const providers: LoginProvider[] = registry.filter(
    (provider) => provider.id === "fungi",
  );
  // Every signed-in provider is selectable while its models still load, and a
  // refused sign-in even when they cannot.
  for (const credential of access) {
    if (providers.some((one) => one.id === credential.providerId)) continue;
    const provider = registry.find((one) => one.id === credential.providerId);
    if (provider !== undefined) providers.push(provider);
    else if (credential.reauthenticate === true)
      providers.push({
        id: credential.providerId,
        name: credential.providerName,
        methods: [],
      });
  }
  for (const model of new Map(
    models.map((model) => [model.providerId, model]),
  ).values()) {
    const provider = registry.find(
      (candidate) => candidate.id === model.providerId,
    );
    if (providers.some((candidate) => candidate.id === model.providerId))
      continue;
    if (provider) providers.push(provider);
    else if (
      access.some(
        (candidate) =>
          candidate.providerId === model.providerId &&
          account.policy.loginAllowed({
            providerId: candidate.providerId,
            method: candidate.type === "oauth" ? "subscription" : "api_key",
            host: account.host,
            scope: account.scope,
            source: "builtin",
          }),
      )
    )
      providers.push({
        id: model.providerId,
        name: model.providerName,
        methods: [],
      });
  }
  const providerId = await interaction.prompt({
    type: "choice",
    message: "Choose a provider",
    summary: "Or follow the Agent's own model.",
    current: currentProviderId ?? defaultChoice,
    collapsedGroup: "More providers",
    options: [
      { value: defaultChoice, label: "Use Agent model" },
      ...providerChoices(providers, access, owner.popularProviderIds)
        .slice(0, maximumModelOptions)
        .map((choice) =>
          failures.some((one) => one.providerId === choice.value)
            ? {
                ...choice,
                description: [choice.description, "Models did not load"]
                  .filter((part) => part !== undefined)
                  .join(" · "),
              }
            : choice,
        ),
    ],
  });
  if (providerId === defaultChoice) return null;
  const provider = providers.find((candidate) => candidate.id === providerId);
  if (!provider)
    throw new WhistleActionError(
      "provider_unavailable",
      "Choose a listed provider.",
    );
  let catalog = models;
  const credential = access.find(
    (candidate) => candidate.providerId === providerId,
  );
  const signIn = credential === undefined || credential.reauthenticate === true;
  if (signIn)
    await signInProvider(
      owner,
      provider,
      interaction,
      credential?.reauthenticate === true
        ? { method: "subscription" }
        : undefined,
    );
  // A provider signed in after this chat opened has no models in its first list.
  if (signIn || !catalog.some((model) => model.providerId === providerId))
    catalog = await interaction.run(() =>
      refreshModels(interaction.signal, providerId),
    );
  const selectedModels = catalog.filter(
    (model) => model.providerId === providerId,
  );
  if (selectedModels.length === 0)
    throw new WhistleActionError(
      "model_unavailable",
      `${provider.name} has no available models. Retry /model.`,
    );
  return { providerId, models: selectedModels };
}

/** Describe and invoke the ordinary model-preference owner from any client. */
export function sessionModelCommandDefinitions(
  session: ModelPreferenceOwner,
  options: SessionModelCommandOptions,
): WhistleContribution["commands"] {
  const save = async (preference: ModelPreference | null) => {
    await session.modelPreference.set(preference);
    options.onModelChanged?.();
  };
  const recent =
    recentModels.get(session.modelPreference.read) ??
    new Map<string, ModelPreference>();
  recentModels.set(session.modelPreference.read, recent);
  const remember = (preference: ModelPreference | null) => {
    if (preference === null) return;
    recent.delete(preference.providerId);
    recent.set(preference.providerId, preference);
    if (recent.size > maximumRememberedProviders) {
      const oldest = recent.keys().next().value;
      if (oldest !== undefined) recent.delete(oldest);
    }
  };
  const preferenceSchema = z
    .record(z.string(), z.json())
    .parse(modelPreferenceJsonSchema);
  const knownChoices = options.models.map((model) => ({
    title: `${model.providerName} · ${model.name}`,
    properties: {
      providerId: { const: model.providerId },
      modelId: { const: model.id },
      reasoning:
        model.reasoning.length === 0 ? false : { enum: [...model.reasoning] },
    },
  }));
  const selectionSchema =
    knownChoices.length === 0
      ? { not: {} }
      : { allOf: [preferenceSchema, { oneOf: knownChoices }] };
  return [
    {
      id: "model",
      title: "Model",
      category: "Settings",
      description: "Choose a model",
      projections: {
        agent: {},
        palette: {},
        help: {},
        slash: { aliases: ["model"], consumesDraft: true },
      },
      action: {
        inputSchema: {
          anyOf: [{ type: "null", title: "Use Agent model" }, selectionSchema],
        },
        outputSchema: { anyOf: [{ type: "null" }, preferenceSchema] },
      },
      availability: options.availability ?? (() => ({ status: "available" })),
      handler: async (input: WhistleExecutionInput) => {
        if (input.arguments === undefined) {
          const interaction = input.interaction;
          if (input.origin === "agent" || interaction === undefined)
            return session.modelPreference.read();
          const saved = await session.modelPreference.read();
          remember(saved);
          // A command built before the list loaded would hide the providers
          // that only the catalog names.
          const listed =
            options.models.length > 0
              ? options.models
              : await interaction.run(() =>
                  options.refreshModels(interaction.signal),
                );
          const providerModels = await chooseProviderModels(
            interaction,
            listed,
            options.account,
            options.refreshModels,
            saved?.providerId,
            options.failures ?? [],
          );
          if (providerModels === null) {
            await interaction.run(() => save(null));
            return interaction.run(() => session.modelPreference.read());
          }
          // Inheritance is a provider choice, but the model list should still
          // identify the model that will answer the next turn.
          const current =
            saved ??
            (await interaction.run(() =>
              options.effectiveModel(interaction.signal),
            ));
          const { providerId, models } = providerModels;
          const previous =
            current?.providerId === providerId
              ? current
              : recent.get(providerId);
          const isCurrent = (model: SessionModelChoice) =>
            model.providerId === current?.providerId &&
            model.id === current.modelId;
          const smartest = [...models].sort(modelSortOrder("smartest"));
          const kept = smartest.slice(0, maximumModelOptions);
          // A long catalog never drops the model that is answering now.
          const ordered = kept.some(isCurrent)
            ? kept
            : [
                ...kept.slice(0, maximumModelOptions - 1),
                ...smartest.filter(isCurrent),
              ];
          const currentIndex = ordered.findIndex(isCurrent);
          const answer = await interaction.prompt({
            type: "choice",
            message: "Choose a model",
            summary: `Models from ${ordered[0]?.providerName ?? "this provider"}.`,
            current: currentIndex < 0 ? undefined : String(currentIndex),
            sorts: modelSorts.map((id) => ({ id, label: sortLabels[id] })),
            options: modelOptions(ordered),
          });
          const model = ordered[Number(answer)];
          if (model === undefined)
            throw new WhistleActionError(
              "model_unavailable",
              "Choose a listed model.",
            );

          const reasoning = await chooseReasoning(
            interaction,
            model,
            previous?.reasoning,
          );
          const chosen: ModelPreference =
            reasoning === undefined
              ? { providerId: model.providerId, modelId: model.id }
              : {
                  providerId: model.providerId,
                  modelId: model.id,
                  reasoning,
                };
          await interaction.run(() => save(chosen));
          remember(chosen);
          // The mounted owner's effective-model label confirms the choice.
          // A success notice would keep the choice dialog focused until Esc.
          return interaction.run(() => session.modelPreference.read());
        }
        let preference: ModelPreference | null;
        try {
          preference = parseModelPreference(input.arguments);
        } catch {
          throw new WhistleActionError(
            "invalid_model_preference",
            "Model preference arguments are invalid",
          );
        }
        if (preference !== null) {
          const selected = preference;
          const chosen = (choice: SessionModelChoice) =>
            choice.providerId === selected.providerId &&
            choice.id === selected.modelId;
          // A hosted list is always read live. A local one is too when this
          // command was built before the list loaded, or predates a sign-in.
          const model =
            (options.account === undefined
              ? undefined
              : options.models.find(chosen)) ??
            (
              await options.refreshModels(
                input.signal ?? new AbortController().signal,
                selected.providerId,
              )
            ).find(chosen);
          if (model === undefined)
            throw new WhistleActionError(
              "model_unavailable",
              "That model is not in the current catalog",
            );
          if (
            selected.reasoning !== undefined &&
            !model.reasoning.includes(selected.reasoning)
          )
            throw new WhistleActionError(
              "reasoning_unavailable",
              "That thinking level is not supported by this model",
            );
        }
        await save(preference);
        remember(preference);
        return session.modelPreference.read();
      },
    },
    {
      id: "thinking",
      title: "Thinking level",
      category: "Settings",
      description: "Choose a thinking level",
      projections: {
        palette: { order: 1 },
        help: {},
        slash: { aliases: ["thinking"], consumesDraft: true },
      },
      availability: options.availability ?? (() => ({ status: "available" })),
      handler: async (input: WhistleExecutionInput) => {
        const interaction = input.interaction;
        if (interaction === undefined)
          throw new WhistleActionError(
            "interaction_required",
            "Choosing a thinking level needs a person.",
          );
        const current = await options.effectiveModel(interaction.signal);
        if (current === null)
          throw new WhistleActionError(
            "model_required",
            options.account === undefined
              ? "No model provider is connected. Connect one in Model keys in Settings, then try /thinking again."
              : "No model provider is connected. Use /login to connect one, then try /thinking again.",
          );
        const answering = (choice: SessionModelChoice) =>
          choice.providerId === current.providerId &&
          choice.id === current.modelId;
        // The list this command was built with may still be loading, or predate
        // a sign-in: read it live before calling the selected model unavailable.
        const model =
          options.models.find(answering) ??
          (
            await interaction.run(() =>
              options.refreshModels(interaction.signal, current.providerId),
            )
          ).find(answering);
        if (model === undefined)
          throw new WhistleActionError(
            "model_unavailable",
            "The selected model is not in the available catalog. Use /model to choose an available model.",
          );
        if (model.reasoning.length === 0)
          throw new WhistleActionError(
            "reasoning_unavailable",
            `${model.name} has no thinking levels.`,
          );
        const reasoning = await chooseReasoning(
          interaction,
          model,
          current.reasoning,
        );
        const chosen: ModelPreference =
          reasoning === undefined
            ? { providerId: model.providerId, modelId: model.id }
            : { providerId: model.providerId, modelId: model.id, reasoning };
        await interaction.run(() => save(chosen));
        return interaction.run(() => session.modelPreference.read());
      },
    },
  ];
}

/** Contribute one model action; owners may update its definitions through the lease. */
export function contributeModelCommands(
  commands: Pick<WhistleRuntime, "contribute">,
  session: ModelPreferenceOwner,
  options: SessionModelCommandOptions,
) {
  return commands.contribute({
    sourceId: options.sourceId,
    namespace: options.namespace,
    commands: sessionModelCommandDefinitions(session, options),
  });
}
