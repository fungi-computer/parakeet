import type { PromptDelivery } from "@fungi.computer/session-wire";
import type {
  WhistleExecutionOrigin,
  WhistleExecutionOutcome,
  WhistleRuntime,
} from "@fungi.computer/whistle";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { useComposer } from "../composer.js";
import {
  useClientContributions,
  useExtensionSlots,
  useParakeetSession,
  useParakeetInteractions,
  useStatus,
} from "../conversation.js";
import { awaitingQueue, type AwaitingQueue } from "../core/awaiting-answer.js";
import { useAwaitingDriver } from "./awaiting-driver.js";
import { advertisedCommands } from "./advertised.js";
import { parakeetBuiltinCommands } from "./builtins.js";
import { composerHints, type ComposerKeys, type KeyHint } from "./hints.js";
import {
  type ParakeetInteractions,
  type ParakeetInteractionState,
} from "./interactions.js";
import { runSlashDraft } from "./run.js";
import {
  completeSlash,
  keyBindings,
  slashRegistry,
  type SlashCompletion,
} from "./slash.js";

/** The Whistle runtime a Parakeet composer runs commands through. */
export type ParakeetCommandRuntime = Pick<
  WhistleRuntime,
  "contribute" | "snapshot" | "subscribe" | "execute" | "present"
>;

/** Inputs for one composer's command controller. */
export type SlashCommandOptions = Readonly<{
  /** Disable command registration, completion and execution for visitor conversations. */
  enabled?: boolean;
  /** The runtime holding host, built-in and advertised commands. */
  commands: ParakeetCommandRuntime;
  /** Execution origin for commands typed in this composer. */
  origin: WhistleExecutionOrigin;
  /** The renderer's composer keys, for hints. */
  keys: ComposerKeys;
  /** Whether a run is active. */
  busy: boolean;
  /** Host-owned interaction store shared with client activity observers. */
  interactionStore?: ParakeetInteractions | undefined;
  /** Whether this host currently has a model selected. */
  hasModel?: (() => boolean | undefined) | undefined;
  /** This host offers the local Apps CLI. */
  localApps?: boolean | undefined;
  /** Use the host palette for /help instead of a separate slash-command list. */
  showCommands?: (() => void | Promise<void>) | undefined;
}>;

/** Everything a renderer needs to draw and drive slash commands. */
export type SlashCommandController = Readonly<{
  /** What to show for the current draft. */
  completion: SlashCompletion;
  /** Whether the completion popover is visible. */
  open: boolean;
  /** Index of the highlighted completion row. */
  selected: number;
  /** Key hints for the current state, most useful first when fitted. */
  hints: readonly KeyHint[];
  /** The command conversation state. */
  interactions: ParakeetInteractionState;
  /** The conversation store, for closing and retrying dialogs. */
  store: ParakeetInteractions;
  /** The decisions waiting on the person; the current one shows above the composer. */
  awaiting: AwaitingQueue;
  /** Move the highlight; false when no list is open. */
  move: (delta: -1 | 1) => boolean;
  /** Highlight one row (pointer hover). */
  highlight: (index: number) => void;
  /** Complete the highlighted row into the draft; false when nothing to complete. */
  complete: () => boolean;
  /** Dismiss the open interaction, then the completion, then the notice. */
  dismiss: () => boolean;
  /** Run the highlighted row, a command draft, or send a prompt. */
  submit: (delivery?: PromptDelivery) => void;
  /**
   * Like `submit`, and the running Agent reads the message now. With nothing
   * typed it is the newest waiting message.
   */
  submitNow: () => void;
  /** Run one completion row (pointer choice). */
  choose: (index: number) => void;
  /** Whether a registered command answers this slash alias and can run now. */
  available: (alias: string) => boolean;
  /** Whether one answers it at all, though it may still be loading. */
  registered: (alias: string) => boolean;
  /** Run the command behind a slash alias, as typing it would, leaving the draft alone. */
  runCommand: (alias: string) => void;
}>;

function failureMessage(
  outcome: WhistleExecutionOutcome | undefined,
): string | undefined {
  if (outcome === undefined || outcome.status === "handled") return undefined;
  if (outcome.status === "failed") return outcome.error.message;
  if (outcome.status === "unavailable") return outcome.reason;
  return `Command ${outcome.status}`;
}

/**
 * The one slash-command controller behind every Parakeet composer. It owns
 * the registry, completion, hints, execution and conversations; renderers
 * only draw its state and forward keys.
 */
export function useSlashCommands(
  options: SlashCommandOptions,
): SlashCommandController {
  const { commands, origin } = options;
  const enabled = options.enabled ?? true;
  const session = useParakeetSession();
  const composer = useComposer();
  const slots = useExtensionSlots();
  const contributions = useClientContributions();
  const contributionsRef = useRef(contributions);
  contributionsRef.current = contributions;
  const scopedInteractions = useParakeetInteractions();
  const store = useMemo(
    () => options.interactionStore ?? scopedInteractions,
    [options.interactionStore, scopedInteractions],
  );
  const interactions = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  useEffect(() => {
    const inspection = interactions.inspection;
    if (
      inspection !== undefined &&
      !contributions.some(
        (entry) =>
          entry.entryId === inspection.entryId &&
          entry.value.panel.some(
            (row) =>
              row.id === inspection.rowId && row.inspection !== undefined,
          ),
      )
    )
      store.inspect(undefined);
  }, [contributions, interactions.inspection, store]);
  const awaiting = awaitingQueue(
    interactions.awaiting.items,
    interactions.awaiting.later,
  );
  const snapshot = useSyncExternalStore(
    commands.subscribe,
    commands.snapshot,
    commands.snapshot,
  );
  const composerRef = useRef(composer);
  composerRef.current = composer;
  const hasModelRef = useRef(options.hasModel);
  hasModelRef.current = options.hasModel;
  const showCommandsRef = useRef(options.showCommands);
  showCommandsRef.current = options.showCommands;
  const hasCommandPalette = options.showCommands !== undefined;

  useEffect(() => {
    if (!enabled) return undefined;
    return store.attach(commands.present);
  }, [commands, enabled, store]);
  useEffect(() => {
    if (!enabled) return;
    const lease = commands.contribute({
      sourceId: "parakeet",
      namespace: "parakeet",
      commands: parakeetBuiltinCommands(commands, {
        hasModel: () => hasModelRef.current?.(),
        localApps: options.localApps,
        showCommands: hasCommandPalette
          ? () => showCommandsRef.current?.()
          : undefined,
        clear: () => {
          composerRef.current.setDraft("");
          store.report(undefined);
        },
      }),
    });
    return () => {
      lease.dispose();
    };
  }, [commands, enabled, store, hasCommandPalette, options.localApps]);
  const advertised = useMemo(
    () =>
      advertisedCommands(
        commands,
        session,
        () => contributionsRef.current,
        (entryId, commandId) => {
          const row = contributionsRef.current
            .find((entry) => entry.entryId === entryId)
            ?.value.panel.find(
              (row) => row.inspection?.commandId === commandId,
            );
          if (row !== undefined) store.inspect({ entryId, rowId: row.id });
        },
      ),
    [commands, session, store],
  );
  useEffect(
    () => () => {
      advertised.dispose();
    },
    [advertised],
  );
  useEffect(() => {
    if (!enabled) {
      advertised.dispose();
      return;
    }
    const [error] = advertised.update(slots);
    if (error !== undefined)
      store.report({
        tone: "error",
        message: `${error.extensionId} commands are unavailable: ${error.message}`,
      });
  }, [advertised, enabled, slots, contributions, store]);

  const { observation } = useStatus();
  useAwaitingDriver({
    enabled,
    commands,
    store,
    contributions,
    online: observation.status === "live",
    requests: interactions.awaiting.requests,
    commandsVersion: snapshot,
  });
  const waiting = interactions.awaiting.items.length > 0;
  useEffect(() => {
    if (!enabled || !waiting) return;
    const lease = commands.contribute({
      sourceId: "parakeet-awaiting",
      namespace: "parakeet-awaiting",
      commands: [
        {
          id: "answer",
          title: "Answer a question",
          category: "Conversation",
          description: "Answer what the Agent is waiting on",
          projections: {
            help: { order: 5 },
            palette: { order: 5 },
            slash: { aliases: ["answer"], order: 5, consumesDraft: true },
          },
          handler: () => {
            store.awaiting.focus();
          },
        },
      ],
    });
    return () => {
      lease.dispose();
    };
  }, [commands, enabled, store, waiting]);
  const registry = useMemo(() => slashRegistry(snapshot), [snapshot]);
  const [dismissed, setDismissed] = useState<string>();
  const [highlighted, setHighlighted] = useState({ draft: "", index: 0 });
  const draft = composer.draft;
  const completion: SlashCompletion =
    !enabled || dismissed === draft || interactions.open !== undefined
      ? { kind: "none" }
      : completeSlash(registry, draft);
  const rowCount = completion.kind === "none" ? 0 : completion.items.length;
  const open =
    completion.kind === "arguments" ||
    (completion.kind === "commands" && rowCount > 0);
  const selected =
    highlighted.draft === draft
      ? Math.min(highlighted.index, Math.max(0, rowCount - 1))
      : 0;
  const hints = composerHints({
    completion,
    busy: options.busy,
    bindings: keyBindings(snapshot),
    keys: options.keys,
  });

  const run = useCallback(
    (delivery: PromptDelivery | "now", replacement?: string) => {
      const current = composerRef.current;
      const send = () => {
        if (delivery === "now") current.sendNow();
        else current.send(delivery);
      };
      if (!enabled || (delivery === "now" && current.draft === "")) {
        send();
        return;
      }
      if (replacement !== undefined) current.setDraft(replacement);
      const submitted = replacement ?? current.draft;
      store.report(undefined);
      setDismissed(submitted);
      void current
        .submitCommand((captured, consumeDraft) =>
          runSlashDraft(captured, commands, send, origin, consumeDraft),
        )
        .then((outcome) => {
          const message = failureMessage(outcome);
          if (
            message !== undefined &&
            store.snapshot().open === undefined &&
            store.lastEnd() !== "cancelled" &&
            store.lastEnd() !== "failed"
          )
            store.report({
              tone: "error",
              message,
            });
        });
    },
    [commands, enabled, origin, store],
  );
  const insertAt = (index: number): string | undefined => {
    if (completion.kind === "commands") return completion.items[index]?.insert;
    if (completion.kind === "arguments") return completion.items[index]?.insert;
    return undefined;
  };
  const choose = (index: number) => {
    const insert = insertAt(index);
    if (insert === undefined) return;
    run(options.busy ? "followUp" : "steer", insert.trimEnd());
  };
  const submit = (delivery: PromptDelivery | "now") => {
    // A bare `/alias ` runs the alias; a typed word prefix runs its word.
    const accepts =
      completion.kind === "commands" ||
      (completion.kind === "arguments" && completion.query.length > 0);
    const insert = accepts && rowCount > 0 ? insertAt(selected) : undefined;
    run(delivery, insert?.trimEnd());
  };
  return {
    completion,
    open,
    selected,
    hints,
    interactions,
    store,
    awaiting,
    move: (delta) => {
      if (rowCount === 0) return false;
      setHighlighted({
        draft,
        index: (selected + delta + rowCount) % rowCount,
      });
      return true;
    },
    highlight: (index) => {
      setHighlighted({ draft, index });
    },
    complete: () => {
      const insert = insertAt(selected);
      if (insert === undefined) return false;
      composer.setDraft(insert);
      return true;
    },
    dismiss: () => {
      if (interactions.open !== undefined) {
        store.close();
        return true;
      }
      if (interactions.inspection !== undefined) {
        store.inspect(undefined);
        return true;
      }
      if (open) {
        setDismissed(draft);
        return true;
      }
      if (interactions.notice !== undefined) {
        store.report(undefined);
        return true;
      }
      return false;
    },
    submit: (delivery = options.busy ? "followUp" : "steer") => {
      submit(delivery);
    },
    submitNow: () => {
      submit("now");
    },
    choose,
    available: (alias) =>
      registry.some(
        (command) =>
          command.alias === alias &&
          command.availability.status === "available",
      ),
    registered: (alias) => registry.some((command) => command.alias === alias),
    runCommand: (alias) => {
      store.report(undefined);
      void runSlashDraft(`/${alias}`, commands, () => undefined, origin).then(
        (outcome) => {
          const message = failureMessage(outcome);
          if (
            message !== undefined &&
            store.snapshot().open === undefined &&
            store.lastEnd() !== "cancelled" &&
            store.lastEnd() !== "failed"
          )
            store.report({ tone: "error", message });
        },
      );
    },
  };
}
