import type { ChatComposerModel } from "./components/ChatComposer.js";
import type { TimelineController } from "./conversation.js";
import type { ModelPreference } from "@fungi.computer/session-wire/model-preference";
import { createContext } from "react";
import {
  providerDisplayNames,
  modelCallCause,
  modelCallCauseSentence,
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
  /** Absent means unknown: failures show as failures, never as setup. */
  modelSetup?: ParakeetModelSetup | undefined;
  /** False when the host has no billing, so no sentence promises or denies credits. Default true. */
  billing?: boolean | undefined;
  /** Opens the host's billing so a Team out of credit can add some; absent, the failure offers no button. */
  addCredit?: (() => void) | undefined;
  /** One-click prompts the empty conversation offers; each sends as written. */
  starters?: readonly string[] | undefined;
}>;

/** Provided by the conversation view; read by the failure and empty states. */
export const ParakeetHostFactsContext = createContext<ParakeetHostFacts>({});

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
  const code = failure.cause.code;
  if (code === "usage-limit-reached") {
    const name = providerDisplayNames.get(failure.provider) ?? failure.provider;
    return {
      ...base,
      usageLimit: true,
      message: `${name} usage limit reached.`,
    };
  }
  if (code === "insufficient_credit")
    return {
      ...base,
      needsCredit: true,
      // One line for every such refusal: a smaller model may not fit either.
      message: "Not enough credit for this.",
    };
  const cause = modelCallCause(failure.cause);
  return {
    ...base,
    unreachable: code === "provider_unavailable",
    setup: code === "setup_required",
    chooseModel: code === "tools_unsupported" || code === "model_retired",
    message:
      cause.kind === "unknown"
        ? (failureMessages.get(code) ?? "The model request failed")
        : modelCallCauseSentence(cause, "failed"),
  };
}

/** A recorded reply wins until a newer choice; before a reply, show the inherited selection. */
export function composerModel(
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
