import { unnamedAdmissionFailure } from "./core/stop-cause.js";
import { noAuthor, type ParakeetAuthorOf } from "./core/author-labels.js";
import {
  ConversationContext,
  useConversationScope,
  useStoreAtom,
  useStoreSetter,
  type ConversationScope,
} from "./conversation-scope.js";
import { nanoid } from "@fungi.computer/cairn";
import {
  isSelectionRefusal,
  ShiitakeError,
} from "@fungi.computer/session-wire";
import {
  type PromptDelivery,
  type PromptCommand,
  type SessionActivity,
  type SessionCompactionMarker,
  type SessionCompactionNotice,
  type SessionContext,
  type SessionExtensionSlots,
  type SessionMessage,
  type SessionPendingPrompts,
  type SessionSnapshot,
} from "@fungi.computer/session-wire";
import type { ClientEntryV1 } from "@fungi.computer/shiitake/client-entry";
import { describeMessages } from "./core/describe-timeline.js";
import {
  createClientContributions,
  type ClientContribution,
} from "./core/client-contributions.js";
import {
  createParakeetInteractions,
  type ParakeetInteractions,
  type ParakeetToast,
  type ParakeetToastAction,
} from "./commands/interactions.js";
import type { WhistleExecutionOutcome } from "@fungi.computer/whistle";
import {
  CancelledError,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { atom, createStore, type Atom, type Getter } from "jotai/vanilla";
import { selectAtom } from "jotai/vanilla/utils";
import {
  atomWithInfiniteQuery,
  atomWithMutation,
  atomWithQuery,
} from "jotai-tanstack-query";
import { useEffect, useMemo, useRef, type ReactNode } from "react";

import {
  buildDurableTimeline,
  buildTimelineTail,
  type PromptRequestIdOf,
} from "./core/build-timeline.js";
import { overlayToolOutput } from "./core/tool-groups.js";
import {
  mergeCompactionNotices,
  mergeCompactions,
  mergeMessages,
} from "./core/session-projection.js";
import {
  reopenDelayMs,
  sessionHistoryQueryOptions,
  sessionQueryOptions,
  waitToReopen,
} from "./core/session-query.js";
import {
  sameSessionViewState,
  sessionActivityStatus,
  sessionViewState,
  type SessionViewState,
} from "./core/session-view-state.js";
import { isCancelledOutcome } from "./commands/run.js";
import type { ParakeetSession } from "./session.js";
import type { LocalPromptAdmission, TimelineItem } from "./store/types.js";
import { reportFailure, stopFailureMessage } from "./lib/failure.js";
import {
  createQueuedRecall,
  recalledPrompt,
  type QueuedRecall,
  type QueuedRecallState,
  type QueuedRecallOutcome,
  type RecalledPrompt,
} from "./core/queued-recall.js";
import {
  SessionUploadError,
  type SessionUpload,
} from "@fungi.computer/session-wire/uploads";
import {
  chatFileFailureMessage,
  savedComposerFile,
  withChatFileLines,
  type ComposerFile,
} from "./core/chat-files.js";
import {
  draftJournal,
  draftIdentityScope,
  type ParakeetDraftIdentity,
  type ParakeetDraftStorage,
} from "./core/draft-storage.js";

const noMessages: readonly SessionMessage[] = Object.freeze([]);
const noCompactions: readonly SessionCompactionMarker[] = Object.freeze([]);
const noCompactionNotices: readonly SessionCompactionNotice[] = Object.freeze(
  [],
);

const noClients: readonly ClientEntryV1[] = Object.freeze([]);
const noContributions: readonly ClientContribution[] = Object.freeze([]);
const noSlots: SessionExtensionSlots = Object.freeze({});
const noPending: SessionPendingPrompts = Object.freeze({
  total: 0,
  hasMore: false,
  prompts: Object.freeze([]),
});
type SubmittedPromptAdmission = LocalPromptAdmission &
  Readonly<{
    submittedDraft: string;
    restoreDraft: boolean;
  }>;
/** A message the person sent that no Agent has confirmed yet. */
export type UnsentPrompt = Readonly<{
  /** The Agent admits this id once, however often it is sent. */
  requestId: string;
  /** The message as typed. */
  text: string;
  /** Whether it steers the running turn or follows it. */
  delivery: PromptDelivery;
  /** How many images ride with it. */
  images: number;
}>;
const connecting: ParakeetObservation = Object.freeze({ status: "connecting" });
const live: ParakeetObservation = Object.freeze({ status: "live" });

/** Stable model identity presented by the current Session. */
export type ParakeetModel = Readonly<{
  /** Provider model identifier. */
  model: string;
  /** Provider identifier. */
  provider: string;
}>;

/** Aggregate usage presented by the current Session timeline. */
export type ParakeetUsage = Readonly<{
  /** Accumulated provider cost. */
  cost: number;
  /** Accumulated token count. */
  tokens: number;
}>;

/** Conversation activity presented by Parakeet. */
export type ParakeetStatus =
  | "connecting"
  | "cancelling"
  | "error"
  | "idle"
  | "queued"
  | "retrying"
  | "sending"
  | "unknown"
  | "streaming"
  | "thinking"
  | "disconnected";

/** Owner activity with the connection states shown while observation opens. */
export type ParakeetSessionViewState =
  | SessionViewState
  | Readonly<{
      /** Session observation is opening. */
      kind: "connecting";
    }>
  | Readonly<{
      /** Session observation is unavailable. */
      kind: "disconnected";
      /** Reason suitable for presentation. */
      cause: string;
    }>;

/** Health of the current Session observation. */
export type ParakeetObservation =
  | Readonly<{
      /** Observation is opening. */
      status: "connecting";
    }>
  | Readonly<{
      /** Observation is current. */
      status: "live";
    }>
  | Readonly<{
      /** Observation failed and can be reopened. */
      status: "unavailable";
      /** Sanitized reason suitable for presentation. */
      reason: string;
    }>;

/** Stable history and replaceable work rendered by a conversation client. */
export type TimelineController = Readonly<{
  /** Remove one owner-admitted queued prompt, never the running turn or draft. */
  cancelQueued: (commandId: string) => Promise<void>;
  /** Have the running Agent read one waiting message now. */
  sendNow: (commandId: string) => Promise<void>;
  /** A queued-input gesture is waiting for its owner. */
  cancellingQueued: boolean;
  /** Durable-backed rows whose identity is stable across progress revisions. */
  settled: readonly TimelineItem[];
  /** Replaceable progress, queued, and optimistic rows. */
  tail: readonly TimelineItem[];
  /** Fixed committed Session positions resolved within the loaded history. */
  positionAnchors: ReadonlyMap<number, string | null>;
  /** Last actually rendered durable row for each loaded command. */
  commandAnchors: ReadonlyMap<string, string>;
  /** Current owner-admitted prompts, independent of the visible history page. */
  queued: SessionPendingPrompts;
  /** Whether more admitted prompts exist beyond this projection. */
  pendingHasMore: boolean;
  /** Whether older history remains, unloaded, before `settled[0]`. */
  hasMoreHistory: boolean;
  /** An older history page is currently loading. */
  loadingOlderHistory: boolean;
  /** Load the next older history page; a no-op while one is in flight. */
  loadOlderHistory: () => void;
  /** Whether a newer evicted page lies beyond the retained history window. */
  hasNewerHistory: boolean;
  /** Refetch the nearest newer page after browsing backward. */
  loadNewerHistory: () => void;
  /** Keep the currently read page visible while the live tail advances. */
  pinVisibleHistory: () => void;
  /** Return to the live page and release paged history. */
  jumpToLatest: () => void;
  /** Newest durable assistant model identity. */
  model?: ParakeetModel | undefined;
  /** The reply model follows the last explicit choice, including provider fallback. */
  modelAfterChoice?: boolean | undefined;
  /** Accumulated durable usage. */
  usage?: ParakeetUsage | undefined;
}>;

/** A host may proceed with restart only after the current journal committed. */
export type ParakeetDraftCheckpoint =
  | Readonly<{
      /** The latest draft is committed and restart may proceed. */
      status: "saved";
    }>
  | Readonly<{
      /** Draft persistence failed; the host must not proceed with restart. */
      status: "failed";
      /** Storage failure explanation for the host. */
      reason: string;
    }>;

/** Draft and prompt operations for the current conversation. */
export type ComposerController = Readonly<{
  /** Stop the current turn. Queued prompts keep draining; the draft is unchanged. */
  cancel: () => Promise<void>;
  /** Current local input. */
  draft: string;
  /** Image cargo restored with a queued prompt, carried through the same journal. */
  images: PromptCommand["images"];
  /** Pictures omitted by the host from the draft restored on this mount. */
  omittedImages: number;
  /** Files riding with the draft. A send names the saved ones by their path. */
  files: readonly ComposerFile[];
  /**
   * Save each file on the Agent's Computer and show it on the draft. A failure
   * is toasted; `addCredit` is offered when credit is what stopped it.
   */
  attachFiles: (
    input: Readonly<{
      files: readonly File[];
      upload: SessionUpload;
      addCredit?: (() => void) | undefined;
    }>,
  ) => void;
  /** Take a file off the draft. A saved file stays on the Computer. */
  removeFile: (key: string) => void;
  /** Shared composer reservation and recall outcome. */
  recallState: QueuedRecallState;
  /** Recall only when the host accepted a plain Up on empty, focused input. */
  recall: () => Promise<QueuedRecallOutcome>;
  /**
   * Commit the latest draft and pending admissions synchronously, even through
   * a callback captured before newer typing. Does not consume, send or withdraw.
   * A resumed provider reads the same Session journal; never replay a copied
   * draft over its newer state. A failed commit leaves the live draft untouched.
   */
  checkpointDraft: () => ParakeetDraftCheckpoint;
  /** Typed reason the latest prompt did not complete. */
  failure: "admission" | "failed" | "cancelled" | "interrupted" | undefined;
  /** Current send could not enter the bounded local admission queue. */
  admissionError: "queue_full" | undefined;
  /** Retry the exact most recent failed prompt. */
  retry: () => void;
  /** Remove one failed local admission from this conversation. */
  dismissFailed: (requestId: string) => void;
  /**
   * Submit the current draft with the requested delivery intent. A caller that
   * must send a prompt once however often it asks names the prompt's
   * `requestId`: the Agent admits one request ID once.
   */
  send: (delivery?: PromptDelivery, requestId?: string) => void;
  /**
   * Send the draft and have the running Agent read it now, or without a draft
   * the newest message that waits. A running command goes on meanwhile.
   */
  sendNow: () => void;
  /**
   * Run a host command, such as Whistle slash dispatch, for the current draft.
   * Parakeet clears the draft only when the command handled it without
   * declining (a refused replacement keeps the text) and the draft was
   * not edited while the command ran. The callback can consume that exact
   * draft on dispatch when the command definition requests it.
   */
  submitCommand: (
    run: (
      draft: string,
      consumeDraft: () => void,
    ) => Promise<WhistleExecutionOutcome | undefined>,
  ) => Promise<WhistleExecutionOutcome | undefined>;
  /** Replace the local input. */
  setDraft: (value: string) => void;
  /** Replace the images riding with the draft; the Session owner admits them on send. */
  setImages: (images: PromptCommand["images"]) => void;
}>;

/** Session activity, observation, and Agent-lifetime controls. */
export type StatusController = Readonly<{
  /** Owner-issued identity of the running or queued Session command. */
  commandId: string | undefined;
  /** Health of the shared Session observation. */
  observation: ParakeetObservation;
  /** Reopen the shared Session observation. */
  reconnect: () => Promise<ParakeetReconnectOutcome>;
  /** Current conversation activity. */
  status: ParakeetStatus;
  /** Owner state, or a typed client connection state when the owner is unreachable. */
  viewState: ParakeetSessionViewState;
  /** Context use as the Session's compaction measures it, once known. */
  context: SessionContext | undefined;
}>;

/** Result of retrying the shared Session observation. */
export type ParakeetReconnectOutcome =
  | Readonly<{
      /** No reconnect was needed. */
      kind: "nothing_to_reconnect";
      /** Existing observation state. */
      state: "connected" | "connecting";
    }>
  | Readonly<{
      /** Session observation reopened. */
      kind: "reconnected";
    }>
  | Readonly<{
      /** Reopening failed. */
      kind: "failed";
      /** Reason suitable for presentation. */
      cause: string;
    }>;

const MAX_UNRESOLVED_LOCAL_ADMISSIONS = 32;

function errorMessage(cause: unknown): string {
  return cause instanceof Error && cause.message.trim().length > 0
    ? cause.message
    : unnamedAdmissionFailure;
}

type PromptImages = PromptCommand["images"];

/** No pictures is `undefined`: the service refuses a prompt with an empty list. */
function joinImages(draft: PromptImages, returned: PromptImages): PromptImages {
  const images = [...(draft ?? []), ...(returned ?? [])];
  return images.length === 0 ? undefined : images;
}

/** The service never answered: the request failed on the way or nothing came back. */
class UnansweredRecovery extends Error {}

function serviceUnreachable(cause: unknown): boolean {
  return (
    cause instanceof UnansweredRecovery ||
    (cause instanceof ShiitakeError &&
      cause.boundary === "runtime" &&
      cause.cause === "unavailable" &&
      // Only a request that broke on the way holds the thrown original; an
      // answer from the service never carries one.
      cause.underlying !== undefined)
  );
}

function admissionFailure(cause: unknown): string {
  return serviceUnreachable(cause)
    ? "The connection was lost"
    : errorMessage(cause);
}

/** A lost withdrawal response must not block a later reconnect from retrying it. */
function boundWithdrawal<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new UnansweredRecovery("Request recovery timed out"));
    }, 10_000);
  });
  return Promise.race([operation, deadline]).finally(() => {
    clearTimeout(timer);
  });
}

function observationCause(cause: unknown): string {
  const message =
    cause instanceof Error && cause.message.trim().length > 0
      ? cause.message.trim()
      : "Session history is unavailable";
  return message.slice(0, 500);
}

/**
 * Show Shiitake's Session status as-is; local admission state only refines an
 * owner-reported `idle`.
 */
function composerStatus(
  snapshot: SessionSnapshot | undefined,
  admissions: readonly LocalPromptAdmission[],
  failure: ComposerController["failure"],
): ParakeetStatus {
  if (snapshot === undefined) return "connecting";
  const view = sessionViewState(snapshot);
  const status = sessionActivityStatus(view);
  if (status !== "idle") return status;
  if (failure !== undefined || view.kind === "error") return "error";
  if (
    admissions.some(
      ({ status: state }) => state === "accepted" || state === "queued-local",
    )
  )
    return "queued";
  if (admissions.some(({ status: state }) => state === "admitting"))
    return "sending";
  return status;
}

function newestDurableCommandId(
  messages: SessionSnapshot["messages"] | undefined,
): string | undefined {
  if (messages === undefined) return undefined;
  let newest: { commandId: string; sequence: number } | undefined;
  for (const message of messages) {
    if (message.value.role !== "user" || message.commandId === null) continue;
    if (newest === undefined || message.sequence > newest.sequence)
      newest = { commandId: message.commandId, sequence: message.sequence };
  }
  return newest?.commandId;
}

function sameImageCargo(
  left: PromptCommand["images"],
  right: PromptCommand["images"],
): boolean {
  const images = left ?? [];
  const originals = right ?? [];
  return (
    images.length === originals.length &&
    images.every((image, index) => {
      const original = originals[index];
      return (
        image.data === original?.data && image.mimeType === original.mimeType
      );
    })
  );
}

type DraftStorageAcquisition =
  | Readonly<{ status: "available"; storage: ParakeetDraftStorage }>
  | Readonly<{ status: "unavailable"; cause: unknown }>;

function acquireDraftStorage(
  supplied: ParakeetDraftStorage | undefined,
): DraftStorageAcquisition {
  if (supplied !== undefined) return { status: "available", storage: supplied };
  try {
    const browser: Readonly<{ localStorage?: ParakeetDraftStorage }> =
      globalThis;
    const storage = browser.localStorage;
    return storage === undefined
      ? {
          status: "unavailable",
          cause: new Error("Browser draft storage is unavailable"),
        }
      : { status: "available", storage };
  } catch (cause) {
    // An opaque-origin sandbox denies even reading the browser's getter.
    return { status: "unavailable", cause };
  }
}

const pageJournals = new WeakMap<QueryClient, ParakeetDraftStorage>();

/**
 * Where a page without browser storage keeps its journals: in memory, for as
 * long as the page lives. A conversation left with a message still waiting to
 * go out, or with images attached, finds both again when it is shown next.
 */
function pageJournal(queryClient: QueryClient): ParakeetDraftStorage {
  const known = pageJournals.get(queryClient);
  if (known !== undefined) return known;
  const journals = new Map<string, string>();
  const storage: ParakeetDraftStorage = {
    getItem: (key) => journals.get(key) ?? null,
    setItem: (key, value) => {
      journals.set(key, value);
    },
    removeItem: (key) => {
      journals.delete(key);
    },
  };
  pageJournals.set(queryClient, storage);
  return storage;
}

function createConversationAtoms(
  session: ParakeetSession,
  queryClient: QueryClient,
  authorOf: ParakeetAuthorOf,
  interactions: ParakeetInteractions,
  draftStorage: DraftStorageAcquisition,
  draftScope: string,
  contributions: Atom<readonly ClientContribution[]>,
  shown: (item: TimelineItem) => boolean,
  /** Where the host lets a person add a key safely, when it has a place. */
  keySettings: () => ParakeetToastAction | undefined,
  clients: readonly ClientEntryV1[],
  persistDraftImage?: (image: NonNullable<PromptImages>[number]) => boolean,
) {
  // A failing description is reported once per entry, not on every recompute.
  const reportedDescriptions = new Set<string>();
  const reportDescriptionFailure = (entryId: string, cause: unknown) => {
    if (reportedDescriptions.has(entryId)) return;
    reportedDescriptions.add(entryId);
    reportFailure(`client message description ${entryId}`, cause);
    // The raw error stays in the log: it is installed code's own text. The
    // person gets a toast, sent after the render that derived the timeline.
    queueMicrotask(() => {
      interactions.toast({
        variant: "error",
        message: `${entryId} couldn't describe a message; showing it as sent.`,
      });
    });
  };
  const journal = draftJournal(
    draftScope,
    draftStorage.status === "available"
      ? draftStorage.storage
      : pageJournal(queryClient),
  );
  const saved = journal.read();
  const omittedDraftImagesAtom = atom(saved.omittedImages ?? 0);
  // In the same page the first request may still be on its way. Its id admits
  // one prompt, so the message goes out again instead of being withdrawn.
  if (draftStorage.status === "unavailable")
    saved.pending = saved.pending.map((pending) => ({
      ...pending,
      status: "queued-local",
    }));
  let mounted = false;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const recoveryReasons = new Map<string, string>();
  for (const pending of saved.pending)
    if (pending.status === "admitting")
      recoveryReasons.set(pending.requestId, "Closed before confirmation");
  const recovering = new Set<string>();
  // Set while a prompt waits to be sent again to a service nobody could reach.
  let resend: AbortController | undefined;
  let resendFailures = 0;
  const queryAtom = atomWithQuery(
    () => sessionQueryOptions(session),
    () => queryClient,
  );
  const snapshotAtom = atom((get) => get(queryAtom).data?.snapshot);
  const lastReplyAtAtom = atom((get) => get(queryAtom).data?.lastReplyAt);

  const pinnedHistoryAtom = atom<SessionSnapshot | undefined>(undefined);
  const historyBeforeAtom = atom(
    (get) =>
      (get(pinnedHistoryAtom) ?? get(snapshotAtom))?.oldestCursor ?? null,
  );
  const historyAtom = atomWithInfiniteQuery(
    (get) => sessionHistoryQueryOptions(session, get(historyBeforeAtom)),
    () => queryClient,
  );
  const hasMoreHistoryAtom = atom((get) => {
    const history = get(historyAtom);
    return history.data === undefined
      ? get(historyBeforeAtom) !== null
      : history.hasNextPage;
  });
  const loadingOlderHistoryAtom = atom((get) => get(historyAtom).isFetching);
  const hasNewerHistoryAtom = atom((get) => {
    const history = get(historyAtom);
    return history.hasPreviousPage || history.data?.newerOverflow === true;
  });
  const loadOlderHistoryAtom = atom(null, (get) => {
    if (!get(hasMoreHistoryAtom) || get(loadingOlderHistoryAtom)) return;
    void get(historyAtom)
      .fetchNextPage({ cancelRefetch: false, throwOnError: true })
      .catch((cause: unknown) => {
        if (!(cause instanceof CancelledError))
          reportFailure("read older Session history", cause);
      });
  });
  const jumpToLatestAtom = atom(null, (_get, set) => {
    set(pinnedHistoryAtom, undefined);
    void queryClient.resetQueries({
      queryKey: sessionHistoryQueryOptions(session).queryKey,
      exact: true,
    });
  });
  const loadNewerHistoryAtom = atom(null, (get, set) => {
    const history = get(historyAtom);
    if (history.isFetching) return;
    if (!history.hasPreviousPage) {
      if (get(hasNewerHistoryAtom)) set(jumpToLatestAtom);
      return;
    }
    void history
      .fetchPreviousPage({ cancelRefetch: false, throwOnError: true })
      .catch((cause: unknown) => {
        if (!(cause instanceof CancelledError))
          reportFailure("read newer Session history", cause);
      });
  });
  const pinVisibleHistoryAtom = atom(null, (get, set) => {
    if (get(pinnedHistoryAtom) === undefined)
      set(pinnedHistoryAtom, get(snapshotAtom));
  });

  const messagesAtom = atom((get) => {
    const history = get(historyAtom);
    const live = get(snapshotAtom)?.messages ?? noMessages;
    const pages =
      history.data?.pages.flatMap((page) => page.messages) ?? noMessages;
    const pinned = get(pinnedHistoryAtom)?.messages ?? noMessages;
    if (pages.length === 0)
      return pinned.length === 0 ? live : mergeMessages(pinned, live);
    return get(hasNewerHistoryAtom)
      ? pages
      : mergeMessages(mergeMessages(pages, pinned), live);
  });
  const compactionsAtom = atom((get) => {
    const history = get(historyAtom);
    const live = get(snapshotAtom)?.compactions ?? noCompactions;
    const pages =
      history.data?.pages.flatMap(
        (page) => page.compactions ?? noCompactions,
      ) ?? noCompactions;
    const pinned = get(pinnedHistoryAtom)?.compactions ?? noCompactions;
    if (pages.length === 0)
      return pinned.length === 0 ? live : mergeCompactions(pinned, live);
    return get(hasNewerHistoryAtom)
      ? pages
      : mergeCompactions(mergeCompactions(pages, pinned), live);
  });
  const compactionNoticesAtom = atom((get) => {
    const history = get(historyAtom);
    const live = get(snapshotAtom)?.compactionNotices ?? noCompactionNotices;
    const pages =
      history.data?.pages.flatMap(
        (page) => page.compactionNotices ?? noCompactionNotices,
      ) ?? noCompactionNotices;
    const pinned =
      get(pinnedHistoryAtom)?.compactionNotices ?? noCompactionNotices;
    if (pages.length === 0)
      return pinned.length === 0 ? live : mergeCompactionNotices(pinned, live);
    return get(hasNewerHistoryAtom)
      ? pages
      : mergeCompactionNotices(mergeCompactionNotices(pages, pinned), live);
  });
  const newestCommandAtom = atom(
    (get) =>
      get(queryAtom).data?.latestPrompt?.commandId ??
      newestDurableCommandId(get(messagesAtom)),
  );
  const pendingAtom = atom((get) => get(snapshotAtom)?.pending ?? noPending);
  // Presentation only: owner snapshots and admission reconciliation stay intact.
  const hiddenQueuedAtom = atom<ReadonlySet<string>>(new Set<string>());
  const cancellingQueuedAtom = atom<string | undefined>(undefined);
  const visiblePendingAtom = atom((get) => {
    const pending = get(pendingAtom);
    const hidden = get(hiddenQueuedAtom);
    const prompts = pending.prompts.filter(
      ({ commandId }) => !hidden.has(commandId),
    );
    return prompts.length === pending.prompts.length
      ? pending
      : {
          ...pending,
          prompts,
          total: pending.total - (pending.prompts.length - prompts.length),
        };
  });
  const reconcileQueuedCancellationAtom = atom(null, (get, set) => {
    const hidden = get(hiddenQueuedAtom);
    const pending = new Set(
      get(pendingAtom).prompts.map(({ commandId }) => commandId),
    );
    const retained = new Set(
      [...hidden].filter(
        (id) => id === get(cancellingQueuedAtom) || pending.has(id),
      ),
    );
    if (retained.size !== hidden.size) set(hiddenQueuedAtom, retained);
  });
  const extensionsAtom = atom(
    (get): SessionExtensionSlots => get(snapshotAtom)?.extensions ?? noSlots,
  );
  let liveToolActivity: SessionActivity | undefined;
  const toolActivityAtom = atom((get) => {
    const query = get(queryAtom);
    const activity = get(snapshotAtom)?.activity;
    if (
      query.isError ||
      query.data?.observation !== "live" ||
      activity?.queue.state !== "running" ||
      activity.activeTool === null
    ) {
      liveToolActivity = undefined;
      return undefined;
    }
    if (
      liveToolActivity?.queue.state === "running" &&
      liveToolActivity.queue.commandId === activity.queue.commandId &&
      liveToolActivity.activeTool === activity.activeTool
    )
      return liveToolActivity;
    liveToolActivity = activity;
    return liveToolActivity;
  });
  /** Each accepted local prompt's request identity, by its owner command. */
  const promptRequestIdsAtom = atom<ReadonlyMap<string, string>>(new Map());
  const requestIdOfAtom = atom((get): PromptRequestIdOf => {
    const requestIds = get(promptRequestIdsAtom);
    return (commandId) => requestIds.get(commandId);
  });
  const durableAtom = atom((get) => {
    const messages = get(messagesAtom);
    const compactions = get(compactionsAtom);
    const notices = get(compactionNoticesAtom);
    const sequences = [
      ...messages.map((message) => message.sequence),
      ...compactions.map((marker) => marker.sequence),
      ...notices.map((notice) => notice.sequence),
    ];
    const oldest = Math.min(...sequences);
    const newest = Math.max(...sequences);
    const positions = get(contributions).flatMap(({ value }) =>
      value.timeline.cells.flatMap(({ afterSequence }) =>
        afterSequence === undefined ||
        (get(hasMoreHistoryAtom) && afterSequence < oldest) ||
        (get(hasNewerHistoryAtom) && afterSequence > newest)
          ? []
          : [afterSequence],
      ),
    );
    return buildDurableTimeline(
      messages,
      compactions,
      get(toolActivityAtom),
      authorOf,
      get(requestIdOfAtom),
      notices,
      positions,
      shown,
    );
  });
  const draftAtom = atom(saved.draft);
  const draftImagesAtom = atom<PromptImages>(
    joinImages(saved.images, undefined),
  );
  const draftDeliveryAtom = atom<PromptDelivery | undefined>(saved.delivery);
  const draftFilesAtom = atom<readonly ComposerFile[]>(saved.files ?? []);
  const uploading = new Map<
    string,
    Readonly<{ name: string; controller: AbortController }>
  >();
  /** An upload ends with its conversation, and never without saying so. */
  const abandonUploads = () => {
    for (const { name, controller } of uploading.values()) {
      if (controller.signal.aborted) continue;
      controller.abort();
      interactions.toast({
        variant: "error",
        message: `${name} was not attached: you left the chat while it was uploading. Attach it again.`,
      });
    }
    uploading.clear();
  };
  const recallReservationAtom = atom<RecalledPrompt | undefined>(saved.recall);
  const recallStateAtom = atom<QueuedRecallState>({ kind: "idle" });
  // The host draft policy keeps new pictures out of the journal. It must not
  // drop ones already saved there, or ones that left in a prompt and came back.
  const keptImages = new WeakSet<NonNullable<PromptImages>[number]>();
  const keepImages = (images: PromptImages) => {
    for (const image of images ?? []) keptImages.add(image);
  };
  keepImages(saved.images);
  let recallOwner: QueuedRecall | undefined;
  const draftRevisionAtom = atom(0);
  const rawAdmissionsAtom = atom<readonly SubmittedPromptAdmission[]>(
    saved.pending,
  );
  const persistAtom = atom(
    null,
    (
      get,
      _set,
      state?: Readonly<{
        draft?: string;
        draftPayload?: Readonly<{
          images?: PromptCommand["images"];
          delivery?: PromptDelivery | undefined;
        }>;
        recall?: RecalledPrompt | null;
        admissions?: readonly SubmittedPromptAdmission[];
        files?: readonly ComposerFile[];
      }>,
    ) => {
      const savedFiles = (state?.files ?? get(draftFilesAtom)).filter(
        (file) => file.state === "saved",
      );
      const draftImages =
        state?.draftPayload === undefined
          ? get(draftImagesAtom)
          : state.draftPayload.images;
      const storedImages = draftImages?.filter(
        (image) =>
          keptImages.has(image) || (persistDraftImage?.(image) ?? true),
      );
      const omittedImages =
        (draftImages?.length ?? 0) - (storedImages?.length ?? 0);
      // A supplied adapter's write failures refuse durable operations. The
      // page's own memory never fails, and is never reported as durable.
      journal.write({
        draft: state?.draft ?? get(draftAtom),
        images: storedImages?.length ? storedImages : undefined,
        omittedImages: omittedImages > 0 ? omittedImages : undefined,
        delivery:
          state?.draftPayload === undefined
            ? get(draftDeliveryAtom)
            : state.draftPayload.delivery,
        files: savedFiles.length === 0 ? undefined : savedFiles,
        recall:
          state?.recall === null
            ? undefined
            : (state?.recall ?? get(recallReservationAtom)),
        pending: (state?.admissions ?? get(rawAdmissionsAtom)).flatMap(
          ({
            status,
            requestId,
            content,
            submittedDraft,
            delivery,
            images,
            restoreDraft,
          }) =>
            status === "admitting" || status === "queued-local"
              ? [
                  {
                    status,
                    requestId,
                    content,
                    submittedDraft,
                    delivery,
                    images,
                    restoreDraft,
                  },
                ]
              : [],
        ),
      });
    },
  );
  const recallAtom = atom(null, (get, set): Promise<QueuedRecallOutcome> => {
    if (get(cancellingQueuedAtom) !== undefined)
      return Promise.resolve("ignored");
    recallOwner ??= createQueuedRecall({
      session: {
        latestPending: async () => {
          const prompt = await session.latestPending();
          return prompt === null ? null : recalledPrompt(prompt);
        },
        cancel: (input) => session.command({ type: "cancel", ...input }),
      },
      recovery: get(recallReservationAtom),
      emptyDraftRevision: () =>
        get(draftAtom) === "" &&
        (get(draftImagesAtom)?.length ?? 0) === 0 &&
        get(draftFilesAtom).length === 0
          ? get(draftRevisionAtom)
          : undefined,
      reserve: (prompt) => {
        set(persistAtom, { recall: prompt });
        set(recallReservationAtom, prompt);
      },
      forget: () => {
        set(persistAtom, { recall: null });
        set(recallReservationAtom, undefined);
      },
      restore: (prompt, revision) => {
        if (
          get(draftRevisionAtom) !== revision ||
          get(draftAtom) !== "" ||
          (get(draftImagesAtom)?.length ?? 0) !== 0
        )
          return false;
        keepImages(prompt.images);
        set(persistAtom, {
          draft: prompt.text,
          draftPayload: { images: prompt.images, delivery: prompt.delivery },
          recall: null,
        });
        set(recallReservationAtom, undefined);
        set(draftImagesAtom, prompt.images);
        set(draftDeliveryAtom, prompt.delivery);
        set(draftAtom, prompt.text);
        set(draftRevisionAtom, (current) => current + 1);
        return true;
      },
      onState: (state) => {
        set(recallStateAtom, state);
        if (state.kind === "too_late" || state.kind === "uncertain")
          interactions.toast({ variant: "warning", message: state.message });
      },
    });
    return recallOwner.recall();
  });
  const latestSubmissionIdAtom = atom<string | undefined>(undefined);
  const checkpointDraftAtom = atom(
    null,
    (_get, set): ParakeetDraftCheckpoint => {
      if (!mounted)
        return {
          status: "failed",
          reason: "Conversation is no longer mounted",
        };
      if (draftStorage.status === "unavailable")
        return {
          status: "failed",
          reason: "Durable draft storage is unavailable",
        };
      try {
        set(persistAtom);
        return { status: "saved" };
      } catch (cause) {
        return { status: "failed", reason: errorMessage(cause) };
      }
    },
  );
  const observedCommandIdsAtom = atom(
    (get) =>
      new Set([
        ...get(durableAtom).commandIds,
        ...get(pendingAtom).prompts.map(({ commandId }) => commandId),
        ...(get(snapshotAtom)?.terminals.map(({ commandId }) => commandId) ??
          []),
      ]),
  );
  const admissionsAtom = atom((get) => {
    const knownCommandIds = get(observedCommandIdsAtom);
    return get(rawAdmissionsAtom).filter(
      (admission) =>
        admission.status === "failed" ||
        admission.commandId === undefined ||
        !knownCommandIds.has(admission.commandId),
    );
  });
  /** Retire a successful local admission only after owner identity is observed. */
  const reconcileAdmissionsAtom = atom(null, (get, set) => {
    const knownCommandIds = get(observedCommandIdsAtom);
    const observedRequests = new Map([
      // Recorded replies have no command: their accepted receipt names the
      // durable entry, not model admission or cancellation.
      ...get(messagesAtom).flatMap(
        ({ id, requestId, commandId }): [string, string][] =>
          requestId === undefined ? [] : [[requestId, commandId ?? id]],
      ),
      ...get(pendingAtom).prompts.map(
        ({ requestId, commandId }): [string, string] => [requestId, commandId],
      ),
    ]);
    for (const candidate of get(rawAdmissionsAtom)) {
      const commandId = observedRequests.get(candidate.requestId);
      if (commandId !== undefined) {
        set(promptRequestIdsAtom, (current) =>
          new Map(current).set(commandId, candidate.requestId),
        );
      }
    }
    set(rawAdmissionsAtom, (current) => {
      const unresolved = current.filter(
        ({ requestId, status, commandId }) =>
          !observedRequests.has(requestId) &&
          (status !== "accepted" ||
            commandId === undefined ||
            !knownCommandIds.has(commandId)),
      );
      if (unresolved.length !== current.length) {
        try {
          set(persistAtom, { admissions: unresolved });
        } catch (cause) {
          reportFailure("save reconciled draft", cause);
        }
      }
      return unresolved.length === current.length ? current : unresolved;
    });
  });
  const admissionErrorAtom =
    atom<ComposerController["admissionError"]>(undefined);
  const setDraftAtom = atom(null, (get, set, value: string) => {
    try {
      set(persistAtom, { draft: value });
    } catch (cause) {
      reportFailure("save current draft", cause);
      interactions.toast({
        variant: "error",
        message: `Draft not saved: ${errorMessage(cause)}`,
      });
    }
    if (get(draftAtom) !== value)
      set(draftRevisionAtom, (revision) => revision + 1);
    set(draftAtom, value);
    set(admissionErrorAtom, undefined);
  });
  const setImagesAtom = atom(
    null,
    (get, set, images: PromptCommand["images"]) => {
      const next =
        images === undefined || images.length === 0 ? undefined : images;
      try {
        set(persistAtom, {
          draftPayload: { images: next, delivery: get(draftDeliveryAtom) },
        });
      } catch (cause) {
        reportFailure("save draft images", cause);
        interactions.toast({
          variant: "error",
          message: `Images not saved: ${errorMessage(cause)}`,
        });
      }
      set(draftImagesAtom, next);
      set(draftRevisionAtom, (revision) => revision + 1);
      set(admissionErrorAtom, undefined);
    },
  );
  /** Replace the chips, and keep the saved ones with the draft. */
  const setFilesAtom = atom(
    null,
    (_get, set, next: readonly ComposerFile[]) => {
      set(draftFilesAtom, next);
      set(admissionErrorAtom, undefined);
      try {
        set(persistAtom);
      } catch (cause) {
        reportFailure("save draft files", cause);
        interactions.toast({
          variant: "error",
          message: `Attached files not saved with the draft: ${errorMessage(cause)}`,
        });
      }
    },
  );
  const changeFileAtom = atom(
    null,
    (get, set, changed: ComposerFile): boolean => {
      const files = get(draftFilesAtom);
      // A conversation that left no longer owns its journal.
      if (!mounted || !files.some(({ key }) => key === changed.key))
        return false;
      set(
        setFilesAtom,
        files.map((file) => (file.key === changed.key ? changed : file)),
      );
      return true;
    },
  );
  const attachFilesAtom = atom(
    null,
    (
      get,
      set,
      {
        files,
        upload,
        addCredit,
      }: Parameters<ComposerController["attachFiles"]>[0],
    ) => {
      for (const file of files) {
        const chip = { key: nanoid(), name: file.name, size: file.size };
        const controller = new AbortController();
        uploading.set(chip.key, { name: file.name, controller });
        set(setFilesAtom, [
          ...get(draftFilesAtom),
          { ...chip, state: "uploading" },
        ]);
        set(draftRevisionAtom, (revision) => revision + 1);
        void upload(file, {
          signal: controller.signal,
          onStarting: () => {
            if (!controller.signal.aborted)
              set(changeFileAtom, { ...chip, state: "starting" });
          },
        })
          .then((done) => {
            if (!controller.signal.aborted)
              set(changeFileAtom, savedComposerFile(chip.key, done));
          })
          .catch((cause: unknown) => {
            if (controller.signal.aborted) return;
            // The cause's words can name the file; the log takes only its code.
            reportFailure(
              "attach chat file",
              new Error(
                cause instanceof SessionUploadError ? cause.code : "unknown",
              ),
            );
            if (!set(changeFileAtom, { ...chip, state: "failed" })) return;
            const toast: ParakeetToast = {
              variant: "error",
              message: chatFileFailureMessage(file.name, cause),
            };
            interactions.toast(
              cause instanceof SessionUploadError &&
                cause.code === "unfunded" &&
                addCredit !== undefined
                ? {
                    ...toast,
                    action: { label: "Add credit", onSelect: addCredit },
                  }
                : toast,
            );
          })
          .finally(() => {
            uploading.delete(chip.key);
          });
      }
    },
  );
  const removeFileAtom = atom(null, (get, set, key: string) => {
    uploading.get(key)?.controller.abort();
    set(draftRevisionAtom, (revision) => revision + 1);
    set(
      setFilesAtom,
      get(draftFilesAtom).filter((file) => file.key !== key),
    );
  });
  /** Consume only the exact draft a command submitted. */
  const clearSubmittedDraftAtom = atom(
    null,
    (get, set, submitted: Readonly<{ draft: string; revision: number }>) => {
      if (
        get(draftRevisionAtom) !== submitted.revision ||
        get(draftAtom) !== submitted.draft
      )
        return;
      set(persistAtom, { draft: "" });
      set(draftAtom, "");
    },
  );
  // Stop names the work it ends. A send still being admitted has no command
  // yet: Stop is remembered and sent the moment the owner admits it.
  let stopOnAdmission: string | undefined;
  const abortAtom = atomWithMutation(
    () => ({
      mutationFn: (commandId: string) =>
        session.command({ type: "cancel", commandId }),
    }),
    () => queryClient,
  );
  // A failed stop rejects so the caller presents it where the person asked:
  // the TUI's /cancel line, or the web composer's toast.
  const stopWork = (get: Getter, commandId: string): Promise<void> =>
    get(abortAtom)
      .mutateAsync(commandId)
      .then((result) => {
        if (result.status === "unknown")
          throw new Error("the Agent has no record of that turn");
        // With the state not known, only this answer tells that it had ended.
        if (
          result.status === "too_late" &&
          get(snapshotAtom)?.activity.queue.state === "unknown"
        )
          throw new Error("it has already ended");
      });

  // One unresolved queued gesture per mounted conversation, like Recall.
  // Accepted masks last only while that identity remains in the bounded owner
  // pending page; stale pre-ack snapshots cannot resurrect the removed row.
  let queuedCancellation: Promise<void> | undefined;
  const cancelQueuedAtom = atom(
    null,
    (get, set, commandId: string): Promise<void> => {
      if (!mounted || get(recallStateAtom).kind === "recalling")
        return Promise.resolve();
      if (queuedCancellation !== undefined) return queuedCancellation;
      if (
        get(hiddenQueuedAtom).has(commandId) ||
        !get(pendingAtom).prompts.some(
          (prompt) => prompt.commandId === commandId,
        )
      )
        return Promise.resolve();
      set(hiddenQueuedAtom, new Set(get(hiddenQueuedAtom)).add(commandId));
      set(cancellingQueuedAtom, commandId);
      const reveal = () => {
        const next = new Set(get(hiddenQueuedAtom));
        next.delete(commandId);
        set(hiddenQueuedAtom, next);
      };
      const operation = Promise.resolve()
        .then(() =>
          session.command({ type: "cancel", commandId, onlyIfPending: true }),
        )
        .then(
          (result) => {
            if (!mounted) return;
            if (result.status === "too_late") {
              reveal();
              interactions.toast({
                variant: "warning",
                message:
                  "Couldn't remove that message: it is no longer pending.",
              });
            }
          },
          () => {
            if (!mounted) return;
            reveal();
            interactions.toast({
              variant: "warning",
              message:
                "Cancellation unconfirmed. That message may still run. Try again or reconnect.",
            });
          },
        )
        .finally(() => {
          queuedCancellation = undefined;
          if (!mounted) return;
          set(cancellingQueuedAtom, undefined);
          set(reconcileQueuedCancellationAtom);
        });
      queuedCancellation = operation;
      return operation;
    },
  );

  // Kept while the message waits; its row leaves once the Agent has read it.
  const sentNowAtom = atom<ReadonlySet<string>>(new Set<string>());
  const sendNowAtom = atom(
    null,
    async (get, set, commandId: string): Promise<void> => {
      if (!mounted || get(sentNowAtom).has(commandId)) return;
      set(sentNowAtom, new Set(get(sentNowAtom)).add(commandId));
      const sending = session.command({ type: "send_now", commandId });
      // "Too late" means the Agent is reading it already.
      await sending.catch((cause: unknown) => {
        reportFailure("send message now", cause);
        if (!mounted) return;
        const kept = new Set(get(sentNowAtom));
        kept.delete(commandId);
        set(sentNowAtom, kept);
        interactions.toast({
          variant: "error",
          message: `Not sent now, it still waits its turn: ${errorMessage(cause)}`,
        });
      });
    },
  );

  const tailAtom = atom((get) => {
    if (get(hasNewerHistoryAtom)) return [];
    const snapshot = get(snapshotAtom);
    const pending = get(visiblePendingAtom);
    return buildTimelineTail(
      get(durableAtom),
      snapshot?.progress ?? null,
      pending.prompts,
      get(admissionsAtom),
      authorOf,
      snapshot?.activity.queue.state === "running"
        ? snapshot.activity.queue.commandId
        : undefined,
      get(sentNowAtom),
      snapshot?.activity.queue.state === "queued" &&
        snapshot.activity.queue.runningWork !== null,
    );
  });
  const timelineAtom = atom<
    Omit<
      TimelineController,
      | "loadOlderHistory"
      | "loadNewerHistory"
      | "jumpToLatest"
      | "pinVisibleHistory"
      | "cancelQueued"
      | "sendNow"
    >
  >((get) => {
    const durable = get(durableAtom);
    const base = {
      pendingHasMore: get(pendingAtom).hasMore,
      queued: get(visiblePendingAtom),
      cancellingQueued:
        get(cancellingQueuedAtom) !== undefined ||
        get(recallStateAtom).kind === "recalling",
      positionAnchors: durable.positionAnchors,
      commandAnchors: durable.commandAnchors,
      hasMoreHistory: get(hasMoreHistoryAtom),
      hasNewerHistory: get(hasNewerHistoryAtom),
      loadingOlderHistory: get(loadingOlderHistoryAtom),
      settled: overlayToolOutput(
        describeMessages(
          durable.items,
          clients,
          get(extensionsAtom),
          reportDescriptionFailure,
        ),
        get(toolActivityAtom) === undefined
          ? []
          : (get(snapshotAtom)?.toolOutput ?? []),
      ),
      tail: get(tailAtom),
    };
    return durable.model === undefined || durable.usage === undefined
      ? base
      : {
          ...base,
          model: durable.model,
          modelAfterChoice:
            (durable.modelSequence ?? -1) >
            (get(snapshotAtom)?.activity.lastModelChoiceSequence ?? -1),
          usage: durable.usage,
        };
  });

  const failureAtom = atom<ComposerController["failure"]>((get) => {
    const admissions = get(admissionsAtom);
    const snapshot = get(snapshotAtom);
    const pending = get(pendingAtom);
    const latestSubmission = get(rawAdmissionsAtom).find(
      ({ requestId }) => requestId === get(latestSubmissionIdAtom),
    );
    const promptPending =
      pending.prompts.length > 0 ||
      admissions.some(({ status }) => status !== "failed");
    if (
      latestSubmission?.status === "failed" &&
      snapshot !== undefined &&
      sessionActivityStatus(sessionViewState(snapshot)) === "idle" &&
      !promptPending
    )
      return "admission";
    if (
      latestSubmission?.status === "admitting" ||
      (latestSubmission?.status === "accepted" &&
        !get(durableAtom).commandIds.has(latestSubmission.commandId ?? "") &&
        !pending.prompts.some(
          ({ commandId }) => commandId === latestSubmission.commandId,
        ) &&
        !snapshot?.terminals.some(
          ({ commandId }) => commandId === latestSubmission.commandId,
        ))
    )
      return undefined;
    if (promptPending) return undefined;
    const newestCommandId = get(newestCommandAtom);
    const outcome = snapshot?.terminals.find(
      ({ commandId }) => commandId === newestCommandId,
    )?.outcome;
    return outcome === "completed" ? undefined : outcome;
  });
  // The same loss reported twice (the watch dropping, then the query giving
  // up on an attempt) is one observation, so recovery runs once for it.
  let observed: ParakeetObservation | undefined;
  const observationAtom = atom<ParakeetObservation>((get) => {
    const query = get(queryAtom);
    const next: ParakeetObservation = query.isError
      ? {
          status: "unavailable",
          reason:
            query.error instanceof Error &&
            query.error.message.trim().length > 0
              ? query.error.message
              : "Session history is unavailable",
        }
      : query.data?.observation === "lost"
        ? {
            status: "unavailable",
            reason: query.data.lostReason ?? "Session history is unavailable",
          }
        : query.data?.observation === "live"
          ? live
          : connecting;
    if (
      observed?.status === "unavailable" &&
      next.status === "unavailable" &&
      observed.reason === next.reason
    )
      return observed;
    observed = next;
    return next;
  });
  const statusAtom = atom((get) => {
    if (get(observationAtom).status === "unavailable") return "disconnected";
    if (get(observationAtom).status === "connecting") return "connecting";
    return composerStatus(
      get(snapshotAtom),
      get(admissionsAtom),
      get(failureAtom),
    );
  });
  const contextAtom = atom(
    (get): SessionContext | undefined => get(snapshotAtom)?.context,
  );
  const commandIdAtom = atom((get) => {
    const queue = get(snapshotAtom)?.activity.queue;
    return queue !== undefined && "commandId" in queue
      ? queue.commandId
      : undefined;
  });
  let ownerView: SessionViewState | undefined;
  const viewStateAtom = atom((get): ParakeetSessionViewState => {
    const observation = get(observationAtom);
    if (observation.status === "unavailable")
      return { kind: "disconnected", cause: observation.reason };
    if (observation.status === "connecting") return { kind: "connecting" };
    if (get(failureAtom) === "admission") {
      const failed = [...get(rawAdmissionsAtom)]
        .reverse()
        .find((admission) => admission.status === "failed");
      return {
        kind: "error",
        cause: (failed?.error ?? unnamedAdmissionFailure).slice(0, 200),
      };
    }
    const snapshot = get(snapshotAtom);
    if (snapshot === undefined) return { kind: "connecting" };
    const next = sessionViewState(snapshot);
    // Keep the readout stable while its meaning is unchanged.
    if (ownerView !== undefined && sameSessionViewState(ownerView, next))
      return ownerView;
    ownerView = next;
    return next;
  });

  // Drafts to be read now, until the Agent has admitted them.
  const nowOnAdmission = new Set<string>();
  const dispatchAdmissionAtom = atom(
    null,
    (
      get,
      set,
      {
        admission,
        consumeDraft,
      }: Readonly<{
        admission: SubmittedPromptAdmission;
        consumeDraft: boolean;
      }>,
    ) => {
      try {
        set(
          persistAtom,
          consumeDraft
            ? { draft: "", draftPayload: {} }
            : { draft: get(draftAtom) },
        );
      } catch (cause) {
        reportFailure("save pending draft before send", cause);
        set(rawAdmissionsAtom, (current) =>
          current.filter(({ requestId }) => requestId !== admission.requestId),
        );
        interactions.toast({
          variant: "error",
          message: `Not sent: ${errorMessage(cause)}`,
        });
        return;
      }
      if (consumeDraft) {
        set(draftImagesAtom, undefined);
        set(draftDeliveryAtom, undefined);
        set(setDraftAtom, "");
      }
      // The offline prompt is saved alongside the draft. Await a fresh owner
      // baseline before attempting admission.
      if (admission.status === "queued-local") return;
      const prompt: PromptCommand = {
        type: "prompt",
        text: admission.content,
        requestId: admission.requestId,
        delivery: admission.delivery,
      };
      void session
        .command(
          admission.images === undefined
            ? prompt
            : { ...prompt, images: admission.images },
        )
        .then((accepted) => {
          if (
            !mounted ||
            !get(rawAdmissionsAtom).some(
              ({ requestId, status }) =>
                requestId === admission.requestId && status === "admitting",
            )
          )
            return;
          const stopRequested = stopOnAdmission === admission.requestId;
          if (stopRequested) stopOnAdmission = undefined;
          const readNow = nowOnAdmission.delete(admission.requestId);
          resendFailures = 0;
          if (accepted.status === "recorded") {
            set(rawAdmissionsAtom, (current) =>
              current.filter(
                (candidate) => candidate.requestId !== admission.requestId,
              ),
            );
            set(persistAtom);
            return;
          }
          set(promptRequestIdsAtom, (current) =>
            new Map(current).set(accepted.commandId, admission.requestId),
          );
          set(rawAdmissionsAtom, (current) =>
            current.map((candidate) =>
              candidate.requestId === admission.requestId
                ? {
                    requestId: candidate.requestId,
                    content: candidate.content,
                    images: candidate.images,
                    submittedDraft: candidate.submittedDraft,
                    restoreDraft: candidate.restoreDraft,
                    delivery: candidate.delivery,
                    commandId: accepted.commandId,
                    status: "accepted",
                  }
                : candidate,
            ),
          );
          set(reconcileAdmissionsAtom);
          set(persistAtom);
          if (readNow && !stopRequested)
            void set(sendNowAtom, accepted.commandId);
          if (stopRequested)
            // No caller waits on a stop deferred until admission; say it here.
            stopWork(get, accepted.commandId).catch((cause: unknown) => {
              reportFailure("stop current turn", cause);
              if (mounted)
                interactions.toast({
                  variant: "error",
                  message: stopFailureMessage(cause),
                });
            });
        })
        .catch((cause: unknown) => {
          if (stopOnAdmission === admission.requestId)
            stopOnAdmission = undefined;
          if (!mounted) return;
          if (
            cause instanceof ShiitakeError &&
            cause.cause === "secret_in_prompt"
          ) {
            set(refuseSecretAtom, admission);
            return;
          }
          // The host is about to replace this page, and says so itself: the
          // text goes back to the box with no failure of its own.
          if (isSelectionRefusal(cause)) {
            set(returnToDraftAtom, admission);
            return;
          }
          // Back in the queue after the feed dropped: this late failure is the
          // same lost connection, and the message goes out again by itself.
          if (
            !get(rawAdmissionsAtom).some(
              ({ requestId, status }) =>
                requestId === admission.requestId && status === "admitting",
            )
          )
            return;
          recoveryReasons.set(admission.requestId, admissionFailure(cause));
          set(recoverAdmissionsAtom);
        });
    },
  );
  /**
   * The owner refused the prompt because it holds a key or password, before
   * admitting anything. There is nothing to withdraw or retry: the text goes
   * back to the draft so the person can take the secret out, and a toast
   * (never inline text) links to the host's key settings.
   */
  const returnToDraftAtom = atom(
    null,
    (get, set, admission: SubmittedPromptAdmission): boolean => {
      const admissions = get(rawAdmissionsAtom);
      if (
        !admissions.some(
          ({ requestId, status }) =>
            requestId === admission.requestId && status === "admitting",
        )
      )
        return false;
      const remaining = admissions.filter(
        ({ requestId }) => requestId !== admission.requestId,
      );
      const currentDraft = get(draftAtom);
      const restored = !admission.restoreDraft
        ? currentDraft
        : currentDraft === ""
          ? admission.submittedDraft
          : `${currentDraft}\n\n${admission.submittedDraft}`;
      keepImages(admission.images);
      const restoredImages = admission.restoreDraft
        ? joinImages(get(draftImagesAtom), admission.images)
        : get(draftImagesAtom);
      try {
        set(persistAtom, {
          draft: restored,
          draftPayload: {
            images: restoredImages,
            delivery: get(draftDeliveryAtom),
          },
          admissions: remaining,
        });
      } catch (cause) {
        reportFailure("restore draft after a refused send", cause);
      }
      set(draftImagesAtom, restoredImages);
      set(rawAdmissionsAtom, remaining);
      set(setDraftAtom, restored);
      return true;
    },
  );
  const refuseSecretAtom = atom(
    null,
    (_get, set, admission: SubmittedPromptAdmission) => {
      if (!set(returnToDraftAtom, admission)) return;
      const toast: ParakeetToast = {
        variant: "error",
        message:
          "Not sent: this message contains a key or password. Nothing was saved.",
      };
      const action = keySettings();
      interactions.toast(action === undefined ? toast : { ...toast, action });
    },
  );
  /** Back to the head of the queue, to be sent again under the same request id. */
  const requeueAdmissionAtom = atom(null, (get, set, id: string) => {
    recoveryReasons.delete(id);
    const requeued = get(rawAdmissionsAtom).map(
      (candidate): SubmittedPromptAdmission =>
        candidate.requestId === id && candidate.status === "admitting"
          ? { ...candidate, status: "queued-local" }
          : candidate,
    );
    set(rawAdmissionsAtom, requeued);
    set(persistAtom);
  });
  /**
   * Neither the send nor its withdrawal got through, though the feed has not
   * noticed yet. The prompt keeps waiting and is sent again after a backoff,
   * or as soon as the browser is back online.
   */
  const resendLaterAtom = atom(null, (_get, set, id: string) => {
    if (resend === undefined) {
      const waiting = new AbortController();
      resend = waiting;
      void waitToReopen(reopenDelayMs(resendFailures), waiting.signal).then(
        (aborted) => {
          if (aborted) return;
          resend = undefined;
          set(maintainRecoveryAtom);
        },
      );
      resendFailures += 1;
    }
    set(requeueAdmissionAtom, id);
  });
  const recoverAdmissionsAtom = atom(null, (get, set) => {
    if (!mounted) return;
    for (const admission of get(rawAdmissionsAtom)) {
      const reason = recoveryReasons.get(admission.requestId);
      if (
        admission.status !== "admitting" ||
        reason === undefined ||
        recovering.has(admission.requestId)
      )
        continue;
      // Only a lost feed puts it back; a refusal from the owner is a failure.
      if (reason === "Disconnected") {
        set(requeueAdmissionAtom, admission.requestId);
        continue;
      }
      recovering.add(admission.requestId);
      void boundWithdrawal(session.withdraw(admission.requestId))
        .then((resolution) => {
          if (
            !mounted ||
            !get(rawAdmissionsAtom).some(
              ({ requestId, status }) =>
                requestId === admission.requestId && status === "admitting",
            )
          )
            return;
          if (resolution.status === "accepted") {
            set(promptRequestIdsAtom, (current) =>
              new Map(current).set(resolution.commandId, admission.requestId),
            );
            set(rawAdmissionsAtom, (current) =>
              current.map((candidate) =>
                candidate.requestId === admission.requestId
                  ? {
                      ...candidate,
                      status: "accepted",
                      commandId: resolution.commandId,
                    }
                  : candidate,
              ),
            );
            set(persistAtom);
            set(reconcileAdmissionsAtom);
            return;
          }
          const currentDraft = get(draftAtom);
          const restored = !admission.restoreDraft
            ? currentDraft
            : currentDraft === ""
              ? admission.submittedDraft
              : `${currentDraft}\n\n${admission.submittedDraft}`;
          const failed = get(rawAdmissionsAtom).map(
            (candidate): SubmittedPromptAdmission =>
              candidate.requestId === admission.requestId
                ? { ...candidate, status: "failed", error: reason }
                : candidate,
          );
          // Commit restoration and removal of the pending record in ONE replacement.
          keepImages(admission.images);
          const restoredImages = admission.restoreDraft
            ? joinImages(get(draftImagesAtom), admission.images)
            : get(draftImagesAtom);
          set(persistAtom, {
            draft: restored,
            draftPayload: {
              images: restoredImages,
              delivery: get(draftDeliveryAtom),
            },
            admissions: failed,
          });
          set(draftImagesAtom, restoredImages);
          set(rawAdmissionsAtom, failed);
          set(setDraftAtom, restored);
          interactions.toast({
            variant: "error",
            message: `Not sent: ${reason}`,
          });
        })
        .catch((cause: unknown) => {
          reportFailure("confirm a sent prompt", cause);
          // Kept, and asked again by the page that replaces this one.
          if (!mounted || isSelectionRefusal(cause)) return;
          if (session.reopensOnLoss !== false && serviceUnreachable(cause))
            set(resendLaterAtom, admission.requestId);
          else
            interactions.toast({
              variant: "error",
              message:
                "Couldn’t check whether your message arrived. It is kept here and checked again when the connection is back.",
            });
        })
        .finally(() => {
          recovering.delete(admission.requestId);
        });
    }
  });
  // Prompts that left the offline queue in this mount: a message typed while
  // one is still in flight waits behind it. Any prompt in flight when the
  // watch drops (queued or sent live) goes back to the head of the queue under
  // the same request id (the owner admits an id once), never to the draft, so
  // the owner still receives them in the order they were sent.
  const fromQueue = new Set<string>();
  const maintainRecoveryAtom = atom(null, (get, set) => {
    const observation = get(observationAtom).status;
    const admissions = get(rawAdmissionsAtom);
    if (observation !== "live") {
      // The feed noticed too: its own reopening decides when to send again.
      resend?.abort();
      resend = undefined;
    } else {
      // Offline prompts leave one at a time, oldest first, so the owner
      // receives them in the order they were sent.
      const queued = admissions.find(({ status }) => status === "queued-local");
      const inFlight = admissions.some(({ status }) => status === "admitting");
      if (queued !== undefined && !inFlight && resend === undefined) {
        const sending: SubmittedPromptAdmission = {
          ...queued,
          status: "admitting",
        };
        set(rawAdmissionsAtom, (current) =>
          current.map((candidate) =>
            candidate.requestId === queued.requestId ? sending : candidate,
          ),
        );
        // Preserve the idempotent request id when reconnect admits the prompt.
        fromQueue.add(sending.requestId);
        set(dispatchAdmissionAtom, { admission: sending, consumeDraft: false });
      }
    }
    for (const [id, timer] of timers) {
      if (
        !admissions.some(
          ({ requestId, status }) => requestId === id && status === "admitting",
        )
      ) {
        clearTimeout(timer);
        timers.delete(id);
        recoveryReasons.delete(id);
      }
    }
    for (const admission of admissions) {
      if (admission.status !== "admitting") continue;
      if (observation === "unavailable")
        recoveryReasons.set(admission.requestId, "Disconnected");
      if (!timers.has(admission.requestId)) {
        timers.set(
          admission.requestId,
          setTimeout(() => {
            recoveryReasons.set(
              admission.requestId,
              "Send confirmation timed out",
            );
            set(recoverAdmissionsAtom);
          }, 30_000),
        );
      }
    }
    if (observation === "live" || observation === "unavailable")
      set(recoverAdmissionsAtom);
  });
  const mountRecoveryAtom = atom(null, (_get, set) => {
    mounted = true;
    set(recallStateAtom, { kind: "idle" });
    set(maintainRecoveryAtom);
    return () => {
      mounted = false;
      modelWait += 1;
      recallOwner?.dispose();
      recallOwner = undefined;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      resend?.abort();
      resend = undefined;
      abandonUploads();
    };
  });
  // At most one press here waits for a model. Another one replaces it, and so
  // does writing, sending or leaving: no key or credit is then used for it.
  let modelWait = 0;
  const holdForModelAtom = atom(
    null,
    async (get, _set, connect: () => Promise<boolean>): Promise<boolean> => {
      const wait = ++modelWait;
      // Text or pictures, a send from here, a send from anywhere else.
      const marks = () => [
        get(draftRevisionAtom),
        get(latestSubmissionIdAtom),
        get(newestCommandAtom),
      ];
      const pressed = marks();
      const connected = await connect();
      return (
        connected &&
        mounted &&
        wait === modelWait &&
        marks().every((mark, index) => mark === pressed[index])
      );
    },
  );
  const unsentPromptsAtom = selectAtom(
    rawAdmissionsAtom,
    (admissions): readonly UnsentPrompt[] =>
      admissions.flatMap(({ status, requestId, content, delivery, images }) =>
        status === "queued-local" || status === "admitting"
          ? [
              {
                requestId,
                text: content,
                delivery,
                images: images?.length ?? 0,
              },
            ]
          : [],
      ),
    (left, right) =>
      left.length === right.length &&
      left.every(
        ({ requestId }, index) => requestId === right[index]?.requestId,
      ),
  );
  const restoreUnsentAtom = atom(
    null,
    async (get, set, prompts: readonly UnsentPrompt[]): Promise<void> => {
      const known = new Set(
        get(rawAdmissionsAtom).map(({ requestId }) => requestId),
      );
      const missing = prompts.filter(({ requestId }) => !known.has(requestId));
      const waiting = missing
        .filter(({ images }) => images === 0)
        .map(({ requestId, text, delivery }): SubmittedPromptAdmission => ({
          requestId,
          content: text,
          submittedDraft: text,
          delivery,
          restoreDraft: true,
          status: "queued-local",
        }));
      if (waiting.length > 0) {
        set(rawAdmissionsAtom, (current) =>
          [...waiting, ...current].slice(0, MAX_UNRESOLVED_LOCAL_ADMISSIONS),
        );
        set(persistAtom);
      }
      // The images are gone with the page. Ask what became of the request
      // first, so a message that did arrive is not offered a second time.
      for (const { requestId, text } of missing.filter(
        ({ images }) => images > 0,
      )) {
        const status = await boundWithdrawal(session.withdraw(requestId)).then(
          (resolution) => resolution.status,
          (cause: unknown) => {
            reportFailure("withdraw unsent prompt", cause);
            return "unreachable" as const;
          },
        );
        if (!mounted) return;
        if (status === "accepted") continue;
        set(
          setDraftAtom,
          [text, get(draftAtom)].filter((part) => part !== "").join("\n\n"),
        );
        interactions.toast({
          variant: "error",
          message:
            status === "unreachable"
              ? "The page closed while your message with images was going out, and the Agent cannot be reached to ask if it arrived. Its text is back in the box."
              : "Not sent: the page closed before your message with images went out. Its text is back in the box; attach the images again.",
        });
      }
    },
  );
  const sendAtom = atom(
    null,
    (get, set, delivery: PromptDelivery = "steer", requestId?: string) => {
      const files = get(draftFilesAtom);
      // An unfinished or failed file is never left out without a word.
      const saved = files.filter((file) => file.state === "saved");
      if (saved.length !== files.length) return;
      const draft = withChatFileLines(get(draftAtom), saved);
      const content = draft;
      if (get(recallStateAtom).kind === "recalling") return;
      if (content.trim() === "" && (get(draftImagesAtom)?.length ?? 0) === 0)
        return;
      const admissions = get(admissionsAtom);
      const unresolved = admissions.filter(({ status }) => status !== "failed");
      // A message sent after the feed returns still waits behind older ones.
      const offline =
        get(observationAtom).status !== "live" ||
        unresolved.some(
          ({ status, requestId }) =>
            status === "queued-local" ||
            (status === "admitting" && fromQueue.has(requestId)),
        );
      if (unresolved.length >= MAX_UNRESOLVED_LOCAL_ADMISSIONS) {
        set(admissionErrorAtom, "queue_full");
        return;
      }
      const admission: SubmittedPromptAdmission = {
        content,
        delivery: get(draftDeliveryAtom) ?? delivery,
        images: get(draftImagesAtom),
        requestId: requestId ?? nanoid(),
        submittedDraft: draft,
        restoreDraft: true,
        status: offline ? "queued-local" : "admitting",
      };
      set(rawAdmissionsAtom, [...admissions, admission]);
      set(latestSubmissionIdAtom, admission.requestId);
      set(admissionErrorAtom, undefined);
      set(dispatchAdmissionAtom, { admission, consumeDraft: true });
      // Their paths are in the message now; a refused save keeps the chips.
      if (
        files.length > 0 &&
        get(rawAdmissionsAtom).some(
          ({ requestId: sent }) => sent === admission.requestId,
        )
      )
        set(setFilesAtom, []);
    },
  );
  const sendDraftNowAtom = atom(null, (get, set): void => {
    if (
      get(draftAtom).trim() !== "" ||
      (get(draftImagesAtom)?.length ?? 0) > 0 ||
      get(draftFilesAtom).length > 0
    ) {
      const requestId = nanoid();
      if (get(snapshotAtom)?.activity.queue.state !== "idle")
        nowOnAdmission.add(requestId);
      set(sendAtom, "steer", requestId);
      return;
    }
    const newest = get(tailAtom).find(
      (item) => item.kind === "user_message" && item.sendNow === "newest",
    );
    if (newest?.kind === "user_message" && newest.commandId !== undefined)
      void set(sendNowAtom, newest.commandId);
  });
  const submitCommandAtom = atom(
    null,
    async (
      get,
      set,
      run: (
        draft: string,
        consumeDraft: () => void,
      ) => Promise<WhistleExecutionOutcome | undefined>,
    ): Promise<WhistleExecutionOutcome | undefined> => {
      const submitted = {
        draft: get(draftAtom),
        revision: get(draftRevisionAtom),
      };
      const outcome = await run(submitted.draft, () => {
        set(clearSubmittedDraftAtom, submitted);
      });
      if (outcome?.status === "handled" && !isCancelledOutcome(outcome))
        set(clearSubmittedDraftAtom, submitted);
      return outcome;
    },
  );
  const retryAtom = atom(null, (get, set) => {
    const admissions = get(admissionsAtom);
    if (get(failureAtom) === "interrupted" || get(failureAtom) === "failed") {
      const snapshot = get(snapshotAtom);
      const commandId = get(newestCommandAtom);
      const prompt = get(queryAtom).data?.latestPrompt;
      if (
        snapshot === undefined ||
        commandId === undefined ||
        prompt?.commandId !== commandId
      )
        return;
      const content = prompt.text;
      // Equal text alone does not make a newer image draft the failed prompt.
      const consumeDraft =
        get(draftAtom) === content &&
        sameImageCargo(get(draftImagesAtom), prompt.images);
      if (
        admissions.filter(({ status }) => status !== "failed").length >=
        MAX_UNRESOLVED_LOCAL_ADMISSIONS
      ) {
        set(admissionErrorAtom, "queue_full");
        return;
      }
      const retry: SubmittedPromptAdmission = {
        content,
        images: prompt.images,
        delivery: "followUp",
        // Every tab retries this failed command under the same new identity.
        // The Session's existing admission owner performs the durable dedupe.
        requestId: "retry:" + commandId,
        submittedDraft: content,
        restoreDraft: consumeDraft,
        status: "admitting",
      };
      set(rawAdmissionsAtom, [...get(rawAdmissionsAtom), retry]);
      set(latestSubmissionIdAtom, retry.requestId);
      set(admissionErrorAtom, undefined);
      set(dispatchAdmissionAtom, {
        admission: retry,
        consumeDraft,
      });
      return;
    }
    const admission = admissions
      .filter((candidate) => candidate.status === "failed")
      .at(-1);
    if (admission === undefined) return;
    if (
      admissions.filter(({ status }) => status !== "failed").length >=
      MAX_UNRESOLVED_LOCAL_ADMISSIONS
    ) {
      set(admissionErrorAtom, "queue_full");
      return;
    }
    const consumeDraft =
      get(draftAtom) === admission.submittedDraft &&
      sameImageCargo(get(draftImagesAtom), admission.images);
    const retry: SubmittedPromptAdmission = {
      content: admission.content,
      delivery: admission.delivery,
      images: admission.images,
      requestId: nanoid(),
      submittedDraft: admission.submittedDraft,
      restoreDraft: consumeDraft,
      status: "admitting",
    };
    set(rawAdmissionsAtom, (current) =>
      current.map((candidate) =>
        candidate.requestId === admission.requestId ? retry : candidate,
      ),
    );
    set(latestSubmissionIdAtom, retry.requestId);
    set(admissionErrorAtom, undefined);
    set(dispatchAdmissionAtom, {
      admission: retry,
      consumeDraft,
    });
  });
  const dismissFailedAtom = atom(null, (get, set, requestId: string) => {
    const admissions = get(rawAdmissionsAtom);
    const remaining = admissions.filter(
      (admission) =>
        admission.requestId !== requestId || admission.status !== "failed",
    );
    if (remaining.length === admissions.length) return;
    set(rawAdmissionsAtom, remaining);
    if (get(latestSubmissionIdAtom) === requestId)
      set(latestSubmissionIdAtom, remaining.at(-1)?.requestId);
  });
  let cancellation: Promise<void> | undefined;
  // Stop ends whatever the composer shows as current work: the owner's running
  // or queued command, else this composer's oldest admitted send, else a send
  // still being admitted.
  const cancelAtom = atom(null, (get): Promise<void> => {
    if (cancellation !== undefined) return cancellation;
    const snapshot = get(snapshotAtom);
    const queue = snapshot?.activity.queue;
    const admissions = get(admissionsAtom);
    let commandId =
      queue !== undefined && "commandId" in queue
        ? queue.commandId
        : admissions.find(({ status }) => status === "accepted")?.commandId;
    // The state names no work, so the newest prompt without an ending is it.
    if (commandId === undefined && queue?.state === "unknown") {
      const newest = get(newestCommandAtom);
      if (!snapshot?.terminals.some((run) => run.commandId === newest))
        commandId = newest;
    }
    if (commandId === undefined) {
      const admitting = admissions.find(({ status }) => status === "admitting");
      if (admitting !== undefined) stopOnAdmission = admitting.requestId;
      else if (queue?.state === "unknown")
        return Promise.reject(
          new Error("this version sees no running turn in this chat"),
        );
      return Promise.resolve();
    }
    const operation = stopWork(get, commandId);
    const tracked = operation.finally(() => {
      if (cancellation === tracked) cancellation = undefined;
    });
    cancellation = tracked;
    return tracked;
  });
  let reconnecting: Promise<ParakeetReconnectOutcome> | undefined;
  const reconnectAtom = atom(null, (get): Promise<ParakeetReconnectOutcome> => {
    const observation = get(observationAtom);
    if (observation.status !== "unavailable")
      return Promise.resolve({
        kind: "nothing_to_reconnect",
        state: observation.status === "live" ? "connected" : "connecting",
      });
    if (reconnecting !== undefined) return reconnecting;
    const query = queryClient.getQueryCache().find({
      queryKey: sessionQueryOptions(session).queryKey,
    });
    if (query === undefined)
      return Promise.resolve({
        kind: "failed",
        cause: "Session observation is unavailable",
      });
    const priorData = query.state.dataUpdateCount;
    const priorError = query.state.errorUpdateCount;
    const retry = new Promise<ParakeetReconnectOutcome>((resolve) => {
      let unsubscribe: () => void = () => undefined;
      let settled = false;
      const finish = (outcome: ParakeetReconnectOutcome) => {
        if (settled) return;
        settled = true;
        unsubscribe();
        clearTimeout(timeout);
        resolve(outcome);
      };
      const inspect = () => {
        if (
          query.state.dataUpdateCount > priorData &&
          queryClient.getQueryData(sessionQueryOptions(session).queryKey)
            ?.observation === "live"
        ) {
          finish({ kind: "reconnected" });
          return;
        }
        if (query.state.errorUpdateCount > priorError)
          finish({
            kind: "failed",
            cause: observationCause(query.state.error),
          });
        // The watch reopens by itself, so a failed attempt is a `lost`
        // observation, not an error: the first one after this click answers it.
        else if (query.state.dataUpdateCount > priorData) {
          const seen = queryClient.getQueryData(
            sessionQueryOptions(session).queryKey,
          );
          if (seen?.observation === "lost")
            finish({
              kind: "failed",
              cause: observationCause(new Error(seen.lostReason)),
            });
        }
      };
      unsubscribe = queryClient.getQueryCache().subscribe((event) => {
        if (event.query === query) inspect();
      });
      const timeout = setTimeout(() => {
        // Streamed "opening" updates also replace TanStack's revert state.
        // Cancel first, then record this real timeout on the existing query
        // without replacing its last coherent snapshot.
        void query.cancel({ revert: true }).then(() => {
          const cause =
            "This conversation didn't load within 10 seconds. Reload the page";
          query.setState({ status: "error", error: new Error(cause) });
          finish({
            kind: "failed",
            cause,
          });
          // The failure is shown, but the Session keeps reopening by itself.
          get(queryAtom)
            .refetch()
            .catch((failure: unknown) => {
              reportFailure("reopen Session after reconnect timeout", failure);
            });
        });
      }, 10_000);
      // A live stream does not settle its refetch promise until the watch closes.
      // The first new snapshot above is the reconnect acknowledgment.
      void get(queryAtom)
        .refetch({ cancelRefetch: true })
        .catch((cause: unknown) => {
          finish({ kind: "failed", cause: observationCause(cause) });
        });
      inspect();
    });
    reconnecting = retry.finally(() => {
      reconnecting = undefined;
    });
    return reconnecting;
  });

  return {
    cancelQueuedAtom,
    sendDraftNowAtom,
    sendNowAtom,
    reconcileQueuedCancellationAtom,
    draftImagesAtom,
    omittedDraftImagesAtom,
    recallStateAtom,
    recallAtom,
    commandIdAtom,
    contextAtom,
    admissionErrorAtom,
    admissionsAtom,
    cancelAtom,
    draftFilesAtom,
    attachFilesAtom,
    removeFileAtom,
    checkpointDraftAtom,
    draftAtom,
    dismissFailedAtom,
    extensionsAtom,
    failureAtom,
    jumpToLatestAtom,
    loadOlderHistoryAtom,
    loadNewerHistoryAtom,
    lastReplyAtAtom,
    observationAtom,
    observedCommandIdsAtom,
    rawAdmissionsAtom,
    maintainRecoveryAtom,
    mountRecoveryAtom,
    pinVisibleHistoryAtom,
    queryAtom,
    reconcileAdmissionsAtom,
    reconnectAtom,
    retryAtom,
    holdForModelAtom,
    setDraftAtom,
    setImagesAtom,
    sendAtom,
    unsentPromptsAtom,
    restoreUnsentAtom,
    snapshotAtom,
    statusAtom,
    viewStateAtom,
    submitCommandAtom,
    timelineAtom,
  };
}

export type ConversationAtoms = ReturnType<typeof createConversationAtoms>;

/**
 * Register where this host lets a person add a key safely: its Model keys or
 * Connections settings today. A prompt refused for holding a key or password
 * links here from its toast. Absent, the toast carries no action.
 */
export function useParakeetKeySettings(
  action: ParakeetToastAction | undefined,
): void {
  const { keySettings } = useConversationScope();
  useEffect(() => {
    if (action === undefined) return undefined;
    keySettings.current = action;
    return () => {
      if (keySettings.current === action) keySettings.current = undefined;
    };
  }, [keySettings, action]);
}

/** Own one renderer-neutral conversation scope over the existing query cache. */
export function ParakeetProvider({
  children,
  session,
  clients = noClients,
  interactionStore,
  authorOf = noAuthor,
  onToast,
  draftStorage,
  draftIdentity,
  persistDraftImage,
}: Readonly<{
  children: ReactNode;
  session: ParakeetSession;
  clients?: readonly ClientEntryV1[] | undefined;
  interactionStore?: ParakeetInteractions | undefined;
  /** Show a transient message; the host owns the toast surface. */
  onToast?: ((toast: ParakeetToast) => void) | undefined;
  /**
   * Browser localStorage when accessible, otherwise session-only drafts.
   * Native hosts supply an atomic file adapter.
   */
  draftStorage?: ParakeetDraftStorage | undefined;
  /** Host policy for draft images only; admitted prompts retain their payload. */
  persistDraftImage?:
    | ((image: NonNullable<ComposerController["images"]>[number]) => boolean)
    | undefined;
  /**
   * Hosts replacing transport endpoints must supply the durable owner pair.
   * Otherwise the Session's logical address names its journal.
   * Exactly one key is used; no previous-address lookup or migration occurs.
   */
  draftIdentity?: ParakeetDraftIdentity | undefined;
  /**
   * Read the author to show from a message's opaque host metadata. Absent,
   * lines show no author.
   */
  authorOf?: ParakeetAuthorOf | undefined;
}>) {
  const queryClient = useQueryClient();
  const acquiredDraftStorage = useMemo(
    () => acquireDraftStorage(draftStorage),
    [draftStorage],
  );
  const draftScope =
    draftIdentity === undefined
      ? session.address
      : draftIdentityScope(draftIdentity);
  const footerPromptOwners = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        clients
          .filter((entry) => entry.promptPresentation === "footer")
          .map((entry) => entry.id),
      ),
    [clients],
  );
  const scope = useMemo(() => {
    const interactions = interactionStore ?? createParakeetInteractions();
    const contributions = atom(noContributions);
    const keySettings: ConversationScope["keySettings"] = {
      current: undefined,
    };
    const shown = (item: TimelineItem) =>
      item.kind !== "user_message" ||
      item.origin === undefined ||
      !footerPromptOwners.has(item.origin.extensionId);
    return {
      atoms: createConversationAtoms(
        session,
        queryClient,
        authorOf,
        interactions,
        acquiredDraftStorage,
        draftScope,
        contributions,
        shown,
        () => keySettings.current,
        clients,
        persistDraftImage,
      ),
      session,
      store: createStore(),
      contributions,
      interactions,
      shown,
      keySettings,
    };
  }, [
    queryClient,
    session,
    interactionStore,
    authorOf,
    clients,
    footerPromptOwners,
    acquiredDraftStorage,
    draftScope,
    persistDraftImage,
  ]);
  useEffect(() => {
    const update = () => {
      scope.store.set(scope.atoms.maintainRecoveryAtom);
    };
    const unobserve = scope.store.sub(scope.atoms.observationAtom, update);
    const unobserveAdmissions = scope.store.sub(
      scope.atoms.rawAdmissionsAtom,
      update,
    );
    const dispose = scope.store.set(scope.atoms.mountRecoveryAtom);
    return () => {
      dispose();
      unobserve();
      unobserveAdmissions();
    };
  }, [scope]);
  useEffect(() => {
    if (onToast === undefined) return undefined;
    return scope.interactions.subscribeToasts(onToast);
  }, [scope, onToast]);
  useEffect(() => {
    if (acquiredDraftStorage.status === "unavailable")
      reportFailure("acquire draft storage", acquiredDraftStorage.cause);
  }, [acquiredDraftStorage]);
  useEffect(() => {
    const reconcile = () => {
      scope.store.set(scope.atoms.reconcileQueuedCancellationAtom);
    };
    const unsubscribe = scope.store.sub(scope.atoms.snapshotAtom, reconcile);
    reconcile();
    return unsubscribe;
  }, [scope]);
  useEffect(() => {
    // The live page is bounded: after a later reset an observed command may no
    // longer be present. Retire its local row once, not just while it is visible.
    const reconcile = () => {
      scope.store.set(scope.atoms.reconcileAdmissionsAtom);
    };
    const unobserve = scope.store.sub(
      scope.atoms.observedCommandIdsAtom,
      reconcile,
    );
    reconcile();
    return () => {
      unobserve();
    };
  }, [scope]);
  useEffect(() => {
    const owner = createClientContributions(clients, (entryId, error) => {
      reportFailure(`client contribution ${entryId}`, error);
      scope.interactions.report({ tone: "error", message: error.message });
    });
    const publish = () => {
      scope.store.set(scope.contributions, owner.snapshot());
    };
    const unsubscribe = owner.subscribe(publish);
    const update = () => {
      owner.update(scope.store.get(scope.atoms.extensionsAtom));
    };
    const unobserve = scope.store.sub(scope.atoms.extensionsAtom, update);
    update();
    return () => {
      unobserve();
      owner.dispose();
      unsubscribe();
    };
  }, [clients, scope]);
  return (
    <ConversationContext.Provider value={scope}>
      {children}
    </ConversationContext.Provider>
  );
}

/** Read stable history and replaceable live work. */
export function useTimeline(): TimelineController {
  const { atoms } = useConversationScope();
  const base = useStoreAtom(atoms.timelineAtom);
  const loadOlderHistory = useStoreSetter(atoms.loadOlderHistoryAtom);
  const loadNewerHistory = useStoreSetter(atoms.loadNewerHistoryAtom);
  const jumpToLatest = useStoreSetter(atoms.jumpToLatestAtom);
  const pinVisibleHistory = useStoreSetter(atoms.pinVisibleHistoryAtom);
  const cancelQueued = useStoreSetter(atoms.cancelQueuedAtom);
  const sendNow = useStoreSetter(atoms.sendNowAtom);
  const { shown } = useConversationScope();
  // View-only: stored prompts, queue counts and fork stay as loaded.
  const settled = useMemo(
    () => base.settled.filter(shown),
    [base.settled, shown],
  );
  const tail = useMemo(() => base.tail.filter(shown), [base.tail, shown]);
  const view = useMemo(
    () => ({ ...base, settled, tail }),
    [base, settled, tail],
  );
  const hidingOnly =
    view.settled.length + view.tail.length === 0 &&
    base.settled.length + base.tail.length > 0;
  const needsOlder =
    hidingOnly && base.hasMoreHistory && !base.loadingOlderHistory;
  // One automatic request per loaded page: a failed fetch leaves the page
  // unchanged, so it is not retried until the reader scrolls up.
  const pageKey = `${base.settled[0]?.id ?? ""}:${String(base.settled.length)}`;
  const requestedPage = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!needsOlder || requestedPage.current === pageKey) return;
    requestedPage.current = pageKey;
    loadOlderHistory();
  }, [needsOlder, pageKey, loadOlderHistory]);
  return useMemo(
    () => ({
      ...view,
      cancelQueued,
      sendNow,
      jumpToLatest,
      loadNewerHistory,
      loadOlderHistory,
      pinVisibleHistory,
    }),
    [
      view,
      cancelQueued,
      sendNow,
      jumpToLatest,
      loadNewerHistory,
      loadOlderHistory,
      pinVisibleHistory,
    ],
  );
}

/** Messages the person sent that no Agent has confirmed yet, oldest first. */
export function useUnsentPrompts(): readonly UnsentPrompt[] {
  return useStoreAtom(useConversationScope().atoms.unsentPromptsAtom);
}

/**
 * Give back messages a host kept through a reload. Text goes out by itself
 * under its own request id; a message whose images are gone returns to the
 * composer, and the person is told. Prompts already known here are ignored.
 * Settles once every message is back in the queue or the composer.
 */
export function useRestoreUnsentPrompts(): (
  prompts: readonly UnsentPrompt[],
) => Promise<void> {
  return useStoreSetter(useConversationScope().atoms.restoreUnsentAtom);
}

/** Dismiss a failed prompt without subscribing the timeline to composer edits. */
export function useDismissFailedPrompt(): (requestId: string) => void {
  const { atoms } = useConversationScope();
  return useStoreSetter(atoms.dismissFailedAtom);
}

/** The Session this conversation observes. */
export function useParakeetSession(): ParakeetSession {
  return useConversationScope().session;
}

/** Read the Session's extension slots, including advertised command catalogs. */
export function useExtensionSlots(): SessionExtensionSlots {
  return useStoreAtom(useConversationScope().atoms.extensionsAtom);
}

/** Read Session activity and operate its observation. */
export function useStatus(): StatusController {
  const { atoms } = useConversationScope();
  const commandId = useStoreAtom(atoms.commandIdAtom);
  const status = useStoreAtom(atoms.statusAtom);
  const viewState = useStoreAtom(atoms.viewStateAtom);
  const observation = useStoreAtom(atoms.observationAtom);
  const reconnect = useStoreSetter(atoms.reconnectAtom);
  const context = useStoreAtom(atoms.contextAtom);
  return useMemo(
    () => ({
      commandId,
      context,
      observation,
      reconnect,
      status,
      viewState,
    }),
    [commandId, context, observation, reconnect, status, viewState],
  );
}

/** Time of the last delivered watch snapshot or frame, not an SSE comment. */
export function useLastSessionReplyAt(): number | undefined {
  return useStoreAtom(useConversationScope().atoms.lastReplyAtAtom);
}

/** Presentation admitted once from the selected Session's already observed slots. */
export function useClientContributions(): readonly ClientContribution[] {
  return useStoreAtom(useConversationScope().contributions);
}

/** The selected Session's ordinary command interaction owner. */
export function useParakeetInteractions(): ParakeetInteractions {
  return useConversationScope().interactions;
}
