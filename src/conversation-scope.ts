import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import type {
  Atom,
  createStore,
  PrimitiveAtom,
  WritableAtom,
} from "jotai/vanilla";
import type { ParakeetInteractions } from "./commands/interactions.js";
import type { ClientContribution } from "./core/client-contributions.js";
import type { ConversationAtoms } from "./conversation.js";
import type { ParakeetToastAction } from "./commands/interactions.js";
import type { ParakeetSession } from "./session.js";
import type { TimelineItem } from "./store/types.js";

/**
 * The scope a ParakeetProvider owns for its conversation, and the hooks that
 * read it. It lives apart from the provider so a surface that only reads the
 * composer (a chat's greeting and its input) never loads the timeline code the
 * provider builds the scope with.
 */
export type ConversationScope = Readonly<{
  atoms: ConversationAtoms;
  session: ParakeetSession;
  store: ReturnType<typeof createStore>;
  contributions: PrimitiveAtom<readonly ClientContribution[]>;
  interactions: ParakeetInteractions;
  /** One visibility policy shared by timeline rows and their fixed anchors. */
  shown: (item: TimelineItem) => boolean;
  /** The key settings a mounted view registered with `useParakeetKeySettings`. */
  keySettings: { current: ParakeetToastAction | undefined };
}>;

export const ConversationContext = createContext<ConversationScope | null>(
  null,
);

export function useConversationScope(): ConversationScope {
  const scope = useContext(ConversationContext);
  if (scope === null)
    throw new Error("Parakeet hooks require a ParakeetProvider");
  return scope;
}

export function useStoreAtom<Value>(atom: Atom<Value>): Value {
  const { store } = useConversationScope();
  const subscribe = useCallback(
    (listener: () => void) => store.sub(atom, listener),
    [atom, store],
  );
  const snapshot = useCallback(() => store.get(atom), [atom, store]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useStoreSetter<Args extends unknown[], Result>(
  atom: WritableAtom<unknown, Args, Result>,
): (...args: Args) => Result {
  const { store } = useConversationScope();
  return useCallback(
    (...args: Args) => store.set(atom, ...args),
    [atom, store],
  );
}
