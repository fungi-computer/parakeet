import type { StoryDefault } from "@ladle/react";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { SetupNotice } from "@fungi.computer/caps/blocks/setup-notice";
import { KeyRound, Sparkles } from "lucide-react";
import { TimelineItem } from "../src/components/TimelineItem.js";
import {
  ParakeetHostFactsContext,
  type ParakeetHostFacts,
} from "../src/host-facts.js";
import type { TimelineItem as Row } from "../src/store/types.js";
import "@fungi.computer/parakeet/styles.css";

export default { title: "Parakeet / First run" } satisfies StoryDefault;

const modelFailure: Row = {
  id: "error-0",
  kind: "assistant_message",
  isError: true,
  pending: false,
  at: 1,
  text: "Model request failed (provider_unavailable). Retry the request.",
  modelFailure: { provider: "openai", cause: { code: "provider_unavailable" } },
  usage: { cost: 0, tokens: 0 },
  providerError: "request_id: req_1",
  repeatCount: 4,
};

const connectModel = { label: "Connect a model", onSelect: () => undefined };

const noModel: ParakeetHostFacts = {
  modelSetup: { state: "missing", fix: connectModel },
};

function Frame({
  facts,
  children,
}: Readonly<{ facts: ParakeetHostFacts; children: React.ReactNode }>) {
  return (
    <ParakeetHostFactsContext.Provider value={facts}>
      <div className="parakeet mx-auto flex max-w-[42rem] flex-col gap-3 p-md">
        {children}
      </div>
    </ParakeetHostFactsContext.Provider>
  );
}

/**
 * No model connected: the timeline folds the failed runs away and the pane
 * centres the one setup panel, as Parakeet does.
 */
export const NoModelConnected = () => (
  <ParakeetHostFactsContext.Provider value={noModel}>
    <div className="parakeet flex h-screen items-center justify-center p-6">
      <SetupNotice
        need="No model connected"
        cause="Agents need a model to reply."
        fix={{ ...connectModel, icon: <KeyRound /> }}
        variant="panel"
      />
    </div>
  </ParakeetHostFactsContext.Provider>
);

/** Four identical failures where setup is not known: one line with a count. */
export const FoldedFailure = () => (
  <Frame facts={{}}>
    <TimelineItem item={modelFailure} />
  </Frame>
);

/** The empty conversation offers the host's starters. */
export const Starters = () => (
  <ParakeetHostFactsContext.Provider value={{}}>
    <div className="parakeet flex h-screen">
      <EmptyState
        actionList={[
          "Plan a weekend trip",
          "Summarize my notes",
          "Draft an email",
        ].map((prompt) => ({
          label: `Try “${prompt}”`,
          icon: <Sparkles />,
          onSelect: () => undefined,
        }))}
        description="Pick a starter, or write your own message."
        title="No messages yet"
        variant="list"
      />
    </div>
  </ParakeetHostFactsContext.Provider>
);
