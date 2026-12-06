import type { ClientContributionV1 } from "@fungi.computer/shiitake/client-entry";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  useClientContributions,
  useParakeetInteractions,
  useParakeetSession,
  useStatus,
} from "./conversation.js";
import type { ParakeetCommandRuntime } from "./commands/use-slash-commands.js";
import {
  createClientActions,
  type ClientActionState,
} from "./core/client-actions.js";

const emptyActions: ReadonlyMap<
  NonNullable<ClientContributionV1["waiting"]>["cancel"],
  ClientActionState
> = new Map();
const noActions = () => emptyActions;
const noSubscription = () => () => undefined;

/** Ordinary advertised actions over the current admitted rows and observation. */
export function useClientActions(commands: ParakeetCommandRuntime) {
  const contributions = useClientContributions();
  const { observation } = useStatus();
  const interactions = useParakeetInteractions();
  const session = useParakeetSession();
  const [owner, setOwner] = useState<ReturnType<typeof createClientActions>>();
  // This mutable input carries committed slots, never an optimistic projection.
  const input = useRef({ contributions, observation });
  input.current = { contributions, observation };
  useEffect(() => {
    const selected = createClientActions({
      commands,
      contributions: () => input.current.contributions,
      unreachable: () => {
        const { observation: seen } = input.current;
        if (seen.status === "live") return undefined;
        return seen.status === "unavailable"
          ? `Can't reach the service: ${seen.reason}`
          : "Reconnecting to the session. Try again in a moment.";
      },
      interactions,
    });
    setOwner(selected);
    return () => {
      selected.dispose();
    };
  }, [commands, interactions, session]);
  useEffect(() => {
    owner?.refresh();
  }, [owner, contributions]);
  const state = useSyncExternalStore(
    owner?.subscribe ?? noSubscription,
    owner?.snapshot ?? noActions,
    owner?.snapshot ?? noActions,
  );
  return {
    /** Current Session-owned state of admitted action intents. */
    state,
    /** This Session's action owner is attached; an unreachable service answers with a toast. */
    enabled: owner !== undefined,
    /** Execute an admitted intent through its owning advertised command. */
    execute: (
      entryId: string,
      action: NonNullable<ClientContributionV1["waiting"]>["cancel"],
      waiting = false,
    ) => owner?.execute(entryId, action, waiting) ?? Promise.resolve(),
  };
}
