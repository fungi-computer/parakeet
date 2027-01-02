import {
  describeCreditRefusal,
  type CreditNoticeFacts,
} from "@fungi.computer/agar/failure";
import { brainLevel } from "@fungi.computer/shiitake/model-list";
import type { ChatComposerModel } from "./components/ChatComposer.js";
import type { TimelineController } from "./conversation.js";
import type { ModelPreference } from "@fungi.computer/session-wire/model-preference";
import { createContext } from "react";
import {
  cutTwiceSentence,
  fungiConnectionSentence,
  providerDisplayNames,
  supplierCause,
  supplierCauseSentence,
  type ModelFailure,
} from "@fungi.computer/mule/model-failure";

/** Whether a model is connected, with the one fix the host offers. */
export type ParakeetModelSetup = Readonly<{
  /** `missing` turns a model failure into the setup notice; `unknown` leaves it a failure. */
  state: "ready" | "missing" | "unknown";
  /** Opens the host's model setup, such as Keys. Required: a notice never has a dead button. */
  fix: Readonly<{
    /** The button text, such as "Add a model key". */
    label: string;
    /** Called when the person chooses it. */
    onSelect: () => void;
  }>;
}>;

/** What the host knows that the conversation needs to speak plainly. */
export type ParakeetHostFacts = Readonly<{
  /** Effective next-turn model resolved by the host; undefined means unknown, null means none. */
  model?: ModelPreference | null | undefined;
  /** Named while no model has replied and the host has no next-turn model. */
  defaultModel?: ModelPreference | undefined;
  /** The models the host offers, by the names it gives them in its picker. */
  models?:
    | readonly Readonly<{
        /** The provider this host lists the model under. */
        providerId: string;
        /** The host's id for the model, as a choice carries it. */
        id: string;
        /** What the host's picker calls it. */
        name: string;
        /** The address a recorded reply names instead of the id, when it differs. */
        upstream?: string | undefined;
      }>[]
    | undefined;
  /** Absent means unknown: failures show as failures, never as setup. */
  modelSetup?: ParakeetModelSetup | undefined;
  /**
   * Opens the host's own window for connecting a model, and says whether one
   * was connected. A message waiting for it is then sent, once.
   */
  connectModel?: (() => Promise<boolean>) | undefined;
  /** False when the host has no billing, so no sentence promises or denies credits. Default true. */
  billing?: boolean | undefined;
  /** Current-person display facts; no balance is inferred from a failed reservation. */
  creditNotice?: CreditNoticeFacts | undefined;
  /** Opens this Team's Billing for an eligible payer; absent, the failure offers no payment button. */
  addCredit?: (() => void) | undefined;
  /** Chooses this conversation's model; absent, a refusal offers no other model. */
  chooseModel?: ((model: ModelPreference) => Promise<void>) | undefined;
  /** One-click prompts the empty conversation offers; each sends as written. */
  starters?: readonly string[] | undefined;
}>;

/** Connect a model, then go on with what waited for it. */
export async function goOnOnceConnected(
  connect: () => Promise<boolean>,
  goOn: (() => void) | undefined,
): Promise<void> {
  if (await connect()) goOn?.();
}

/** Provided by the conversation view; read by the failure and empty states. */
export const ParakeetHostFactsContext = createContext<ParakeetHostFacts>({});

/**
 * Names no model: this may already be the cheapest one. A cheaper model that
 * would work arrives as the `cheaper` fact and gets its own button.
 */
const outOfCredit = describeCreditRefusal().message;

/**
 * Why the credit does not cover a message, as the host saved it: too little is
 * left, a payment is disputed, or an old debt is paid first. The host's own
 * button opens Billing, so the saved link shows as its words. Without a
 * sentence only a bare code was saved, which nobody reads.
 */
function creditSentence(saved: string): string {
  const words = saved.replaceAll(/\[([^\]]+)\]\([^)\s]*\)/gu, "$1").trim();
  return /\s/u.test(words) ? words : outOfCredit;
}

const failureMessages: ReadonlyMap<ModelFailure["cause"]["code"], string> =
  new Map([
    ["setup_required", "No model is connected"],
    [
      "tools_unsupported",
      "This model can’t use tools here. Pick one marked tools.",
    ],
    ["request_failed", "The model request failed"],
  ]);

/** A failed model run in plain words; `detail` is the stored text, kept for a details disclosure. */
export type PlainModelFailure = Readonly<{
  unreachable: boolean;
  /** No model provider is connected: the fix is setup, not a retry. */
  setup: boolean;
  /** The model is retired or cannot run Agent tools; changing models is the fix. */
  chooseModel: boolean;
  /** Exhausted usage or account quota cannot be fixed by retrying this request. */
  usageLimit: boolean;
  /** The Team's credit cannot cover the request; the fix is adding credit, not a retry. */
  needsCredit: boolean;
  /** A cheaper model that the free credit covers for the same request. */
  cheaper?: Readonly<{ providerId: string; modelId: string; name: string }>;
  message: string;
  detail: string;
}>;

/** Describe typed failure facts; display text alone never supplies a cause or provider. */
export function plainModelFailure(
  failure: ModelFailure | undefined,
  text: string,
): PlainModelFailure | undefined {
  if (failure === undefined) return undefined;
  const base = {
    unreachable: false,
    setup: false,
    chooseModel: false,
    usageLimit: false,
    needsCredit: false,
    detail: text,
  };
  const { cause: failed } = failure;
  const { code } = failed;
  if (code === "usage-limit-reached") {
    const name = providerDisplayNames.get(failure.provider) ?? failure.provider;
    return {
      ...base,
      usageLimit: true,
      message: `${name} usage limit reached.`,
    };
  }
  if (failed.code === "insufficient_credit")
    return {
      ...base,
      needsCredit: true,
      message:
        failed.cutTwice === true
          ? cutTwiceSentence
          : failed.needsUsd === undefined
            ? creditSentence(text)
            : "This model needs at least $" +
              failed.needsUsd +
              " free for this message.",
      ...(failed.cheaper !== undefined && { cheaper: failed.cheaper }),
    };
  const cause = supplierCause(failure.cause);
  return {
    ...base,
    unreachable: code === "provider_unavailable",
    setup: code === "setup_required",
    chooseModel: code === "tools_unsupported" || code === "model_retired",
    message:
      text === fungiConnectionSentence
        ? fungiConnectionSentence
        : cause.kind === "unknown"
          ? (failureMessages.get(code) ?? "The model request failed")
          : supplierCauseSentence(cause),
  };
}

/** The model the composer names, by the host's own name for it when it has one. */
export function composerModel(
  {
    model: host,
    defaultModel,
    models,
  }: Pick<ParakeetHostFacts, "model" | "defaultModel" | "models">,
  timeline: Pick<TimelineController, "model" | "modelAfterChoice">,
): ChatComposerModel | undefined {
  const model =
    nextTurnModel(host, timeline) ??
    (host === undefined && defaultModel !== undefined
      ? { provider: defaultModel.providerId, model: defaultModel.modelId }
      : undefined);
  if (model === undefined) return undefined;
  // A choice carries the host's id; a recorded reply, the gateway's address.
  const listed = models?.find(
    (offered) =>
      (offered.providerId === model.provider && offered.id === model.model) ||
      offered.upstream === model.model,
  );
  // Only the listed entry says which model a host's short id stands for.
  const brain = brainLevel(
    listed ?? { providerId: model.provider, id: model.model },
  );
  return {
    ...model,
    ...(listed !== undefined && { name: listed.name }),
    ...(brain !== undefined && { brain }),
  };
}

/** A recorded reply wins until a newer choice; before a reply, show the inherited selection. */
function nextTurnModel(
  host: ParakeetHostFacts["model"],
  timeline: Pick<TimelineController, "model" | "modelAfterChoice">,
): ChatComposerModel | undefined {
  const latest = timeline.model;
  if (timeline.modelAfterChoice && latest !== undefined) {
    if (host === undefined) return latest;
    const sameModel =
      host !== null &&
      host.providerId === latest.provider &&
      host.modelId === latest.model;
    return {
      ...latest,
      reasoning: sameModel ? (host.reasoning ?? "default") : "default",
    };
  }
  if (host === undefined) return latest;
  if (host === null) return undefined;
  return {
    provider: host.providerId,
    model: host.modelId,
    reasoning: host.reasoning ?? "default",
  };
}
