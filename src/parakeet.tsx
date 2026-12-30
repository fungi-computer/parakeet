import type { ClientEntryV1 } from "@fungi.computer/shiitake/client-entry";
import { useCreditWaitLine } from "./use-credit-wait-line.js";
import { expectsHardwareKeyboard } from "@fungi.computer/caps/lib/hardware-keyboard";
import { Button } from "@fungi.computer/caps/components/button";
import { cleanCopyWithin } from "@fungi.computer/caps/lib/clean-copy";
import { FailureLine } from "@fungi.computer/caps/components/failure-line";
import { SetupNotice } from "@fungi.computer/caps/blocks/setup-notice";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import {
  ParakeetHostFactsContext,
  composerModel,
  goOnOnceConnected,
  type ParakeetHostFacts,
} from "./host-facts.js";
import { Dialog, DialogContent } from "@fungi.computer/caps/components/dialog";
import { ScrollToBottomBlob } from "@fungi.computer/caps/components/scroll-to-bottom-blob";
import { createWhistle } from "@fungi.computer/whistle";
import {
  elementScroll,
  observeElementRect,
  useVirtualizer,
} from "@tanstack/react-virtual";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { KeyRound, Sparkles } from "lucide-react";

import {
  type ParakeetSessionViewState,
  ParakeetProvider,
  useParakeetKeySettings,
  useParakeetSession,
  useParakeetInteractions,
  useClientContributions,
  useDismissFailedPrompt,
  useStatus,
  useTimeline,
} from "./conversation.js";
import { useComposer, useHeldHostFacts } from "./composer.js";
import { reportFailure, stopFailureMessage } from "./lib/failure.js";
import {
  initialToolDisclosure,
  retriedCallsFor,
  toggleDisclosure,
} from "./core/tool-groups.js";
import {
  authorDisplayNames,
  type ParakeetAuthorOf,
} from "./core/author-labels.js";
import type { ToolItem, UserMessageItem } from "./store/types.js";
import { useTimelineItemKey } from "./core/use-timeline-item-key.js";
import type { ParakeetSession } from "./session.js";
import type { SessionUpload } from "@fungi.computer/session-wire/uploads";
import { turnIsRunning } from "./core/session-view-state.js";
import {
  ChatComposer,
  sessionReadout,
  type ChatComposerProps,
} from "./components/ChatComposer.js";
import type { ParakeetToast } from "./commands/interactions.js";
import { runStopSentence } from "./core/stop-cause.js";
import { ClientRows } from "./components/ClientRows.js";
import { useQuietSign } from "./components/ComposerBusy.js";
import { useClientActions } from "./client-contributions.js";
import { placeClientTimeline } from "./core/client-timeline.js";
import type { RowV1 } from "@fungi.computer/gills";
import { InteractionPanel } from "./components/InteractionPanel.js";
import {
  useSlashCommands,
  type ParakeetCommandRuntime,
  type SlashCommandController,
} from "./commands/use-slash-commands.js";
import { useAgentRenamed } from "./use-agent-renamed.js";
import {
  AnswerWaitContext,
  RetriedCallsContext,
} from "./components/ToolGroup.js";
import { useKeptSpace } from "./components/use-kept-space.js";
import { TimelineItem } from "./components/TimelineItem.js";
import { MarkdownPolicyContext } from "./components/MarkdownRenderer.js";

/** Public composer options for an anonymous visitor conversation. */
export type ParakeetVisitor = Readonly<{
  /** Agent display name used by the visitor's composer. */
  agentName: string;
}>;

/** Props for the standalone retained conversation surface. */
export type ParakeetProps = Readonly<{
  /**
   * Show no author line on prompts while one human has written them all, so a
   * solo chat carries no label; it appears once a second person writes.
   */
  hideSoleAuthor?: boolean | undefined;
  /** Show short identity suffixes for same-named authors; never in visitor mode. */
  disambiguateAuthors?: boolean | undefined;
  /**
   * Read the author to show from a message's opaque host metadata. Absent,
   * lines show no author.
   */
  authorOf?: ParakeetAuthorOf | undefined;
  /** Visitor mode hides internal readouts and disables slash commands. */
  visitor?: ParakeetVisitor | undefined;
  /** Visitor conversations render Markdown without loading images or unsafe links. */
  markdownPolicy?: "session" | "visitor";
  /** The typed Session client observed by the conversation surface. */
  session: ParakeetSession;
  /** Client entries selected by the host's composition root. */
  clients?: readonly ClientEntryV1[] | undefined;
  /** Optional Caps action style for a host-specific quieter composer. */
  composerActionVariant?: "primary" | "outline" | undefined;
  /**
   * Offer Retry on a run that stopped. A host turns it off where what the
   * person sends is their own reply, because Retry sends the prompt again.
   */
  retryRuns?: boolean | undefined;
  /** Optional caller-owned actions for a completed tool result. */
  renderToolActions?: ((item: ToolItem) => ReactNode) | undefined;
  /** Optional host claim: true hides this item's image parts from the tool body because the host shows them. */
  claimsToolMedia?: ((item: ToolItem) => boolean) | undefined;
  /** Optional caller-owned attachment below a settled assistant reply. */
  renderAssistantAttachment?: ((text: string) => ReactNode) | undefined;
  /** Optional caller-owned attachment below a person's or host's message. */
  renderUserAttachment?: ((item: UserMessageItem) => ReactNode) | undefined;
  /** Optional display text; attachments still receive the original reply. */
  formatAssistantText?: ((text: string) => string) | undefined;
  /** Host navigation for transcript links; true prevents browser navigation. */
  onLink?: ((href: string) => boolean) | undefined;
  /** Send transient command information and failures to the host toast surface. */
  onToast?: ((toast: ParakeetToast) => void) | undefined;
  /** Authorize and open a typed target through the host's navigation owner. */
  onOpen?: ((target: NonNullable<RowV1["open"]>) => void) | undefined;
  /** The Agent renamed itself in this conversation; refresh any copy of its name. */
  onAgentRenamed?: (() => void) | undefined;
  /** Optional caller-owned empty conversation state. */
  empty?: ReactNode | undefined;
  /** What the host knows: model setup, billing and starter prompts. */
  hostFacts?: ParakeetHostFacts | undefined;
  /** Optional host Whistle runtime; Parakeet makes its own when omitted. */
  commands?: ParakeetCommandRuntime | undefined;
}>;

/** Props for the reusable retained conversation view. */
export type ParakeetViewProps = Readonly<{
  /** Hide the prompt author line while one human has written every prompt. */
  hideSoleAuthor?: boolean | undefined;
  /** Show short identity suffixes for same-named authors; never in visitor mode. */
  disambiguateAuthors?: boolean | undefined;
  /** Visitor mode hides internal readouts and disables slash commands. */
  visitor?: ParakeetVisitor | undefined;
  /** Optional Caps action style for a host-specific quieter composer. */
  composerActionVariant?: "primary" | "outline" | undefined;
  /**
   * Offer Retry on a run that stopped. A host turns it off where what the
   * person sends is their own reply, because Retry sends the prompt again.
   */
  retryRuns?: boolean | undefined;
  /**
   * What the empty composer says, such as "Message Moss…". Absent, the composer
   * says "Message agent…"; a visitor conversation always names its Agent.
   */
  placeholder?: string | undefined;
  /** Optional caller-owned actions for a completed tool result. */
  renderToolActions?: ((item: ToolItem) => ReactNode) | undefined;
  /** Optional host claim: true hides this item's image parts from the tool body because the host shows them. */
  claimsToolMedia?: ((item: ToolItem) => boolean) | undefined;
  /** Optional caller-owned attachment below a settled assistant reply. */
  renderAssistantAttachment?: ((text: string) => ReactNode) | undefined;
  /** Optional caller-owned attachment below a person's or host's message. */
  renderUserAttachment?: ((item: UserMessageItem) => ReactNode) | undefined;
  /** Optional display text; attachments still receive the original reply. */
  formatAssistantText?: ((text: string) => string) | undefined;
  /** Host navigation for transcript links; true prevents browser navigation. */
  onLink?: ((href: string) => boolean) | undefined;
  /** Authorize and open a typed target through the host's navigation owner. */
  onOpen?: ((target: NonNullable<RowV1["open"]>) => void) | undefined;
  /** The Agent renamed itself in this conversation; refresh any copy of its name. */
  onAgentRenamed?: (() => void) | undefined;
  /** An approval or question opened that a person must answer, or was answered. */
  onWaitingChange?: ((waiting: boolean) => void) | undefined;
  /** Optional caller-owned empty conversation state. */
  empty?: ReactNode | undefined;
  /** What the host knows: model setup, billing and starter prompts. */
  hostFacts?: ParakeetHostFacts | undefined;
  /** Focus the composer when the conversation opens, so the person can just type. */
  autoFocus?: boolean | undefined;
  /** A new value puts the caret back in the composer, even when already open. */
  focusRequest?: string | undefined;
  /**
   * Optional host Whistle runtime holding the host's own commands. Parakeet
   * adds its built-ins and the Session's advertised commands to it, and makes
   * a private runtime when this is omitted.
   */
  commands?: ParakeetCommandRuntime | undefined;
}>;

/** Render the retained conversation surface within one Parakeet provider. */
export function ParakeetView({
  hideSoleAuthor,
  disambiguateAuthors,
  visitor,
  composerActionVariant,
  retryRuns,
  placeholder,
  empty,
  hostFacts,
  autoFocus,
  focusRequest,
  commands,
  renderToolActions,
  claimsToolMedia,
  renderAssistantAttachment,
  renderUserAttachment,
  formatAssistantText,
  onLink,
  onOpen,
  onAgentRenamed,
  onWaitingChange,
}: ParakeetViewProps): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(
    () =>
      transcript.current ? cleanCopyWithin(transcript.current) : undefined,
    [],
  );
  // Opening a conversation puts the caret in the composer; a click elsewhere keeps it.
  useEffect(() => {
    if (autoFocus === true || focusRequest !== undefined)
      textareaRef.current?.focus();
  }, [autoFocus, focusRequest]);
  const [ownCommands] = useState(() => createWhistle());
  const slash = useSlashCommands({
    enabled: visitor === undefined,
    commands: commands ?? ownCommands,
    origin: "browser",
    // A touch-only keyboard has no Shift+Enter: there Enter makes the new line.
    keys: expectsHardwareKeyboard()
      ? { newline: "Shift+Enter" }
      : { enterSends: false, newline: "Enter" },
    busy: useBusy(),
  });
  const clientActions = useClientActions(commands ?? ownCommands);
  const contributions = useClientContributions();
  // The decision in the composer is not also a footer row.
  const answering = slash.awaiting.current?.key;
  const questionKeys = new Set(slash.awaiting.items.map((item) => item.key));
  const deferredQuestions = contributions.map(({ entryId, value }) => (
    <ClientRows
      key={entryId}
      entryId={entryId}
      rows={value.panel.filter((row) => {
        const key = JSON.stringify([entryId, row.id]);
        return key !== answering && questionKeys.has(key);
      })}
      actions={clientActions}
      onOpen={onOpen}
    />
  ));
  // The calls whose question card is open are waiting on the person.
  const askingCalls = useMemo(
    () =>
      new Set(
        slash.awaiting.items.flatMap((item) =>
          item.toolCallId === undefined ? [] : [item.toolCallId],
        ),
      ),
    [slash.awaiting.items],
  );
  const timelineController = useTimeline();
  useAgentRenamed(timelineController.settled, onAgentRenamed);
  const facts = useHeldHostFacts(hostFacts ?? noHostFacts);
  const placed = useMemo(
    () =>
      placeClientTimeline(
        contributions,
        timelineController.commandAnchors,
        timelineController.positionAnchors,
      ),
    [
      contributions,
      timelineController.commandAnchors,
      timelineController.positionAnchors,
    ],
  );
  return (
    <ParakeetHostFactsContext.Provider value={facts}>
      <div
        className="parakeet flex h-full min-h-0 flex-col items-stretch"
        data-parakeet="standalone"
        data-testid="parakeet-view"
        ref={transcript}
        onClickCapture={(event) => {
          const anchor =
            event.target instanceof Element
              ? event.target.closest("a[href]")
              : null;
          if (anchor instanceof HTMLAnchorElement && onLink?.(anchor.href))
            event.preventDefault();
        }}
      >
        <div className="flex min-h-0 w-full flex-1 flex-col border-r border-base-300">
          <AnswerWaitContext.Provider value={askingCalls}>
            <ConversationTimeline
              hideSoleAuthor={hideSoleAuthor === true}
              disambiguateAuthors={
                visitor === undefined && disambiguateAuthors === true
              }
              clientActions={clientActions}
              deferredQuestions={deferredQuestions}
              onOpen={onOpen}
              focusAfterJump={textareaRef}
              empty={empty}
              retryRuns={retryRuns}
              renderToolActions={renderToolActions}
              claimsToolMedia={claimsToolMedia}
              renderAssistantAttachment={renderAssistantAttachment}
              renderUserAttachment={renderUserAttachment}
              formatAssistantText={formatAssistantText}
            />
          </AnswerWaitContext.Provider>
          {contributions.some(({ entryId, value }) =>
            value.panel.some(
              (row) =>
                JSON.stringify([entryId, row.id]) !== answering &&
                !questionKeys.has(JSON.stringify([entryId, row.id])),
            ),
          ) ? (
            <section
              aria-label="Session extension controls"
              className="w-full shrink-0 border-t border-base-300 bg-base-100"
            >
              {contributions.map(({ entryId, value: contribution }) => {
                const value = {
                  ...contribution,
                  panel: contribution.panel.filter(
                    (row) =>
                      JSON.stringify([entryId, row.id]) !== answering &&
                      !questionKeys.has(JSON.stringify([entryId, row.id])),
                  ),
                };
                // An extension's retained-event notice and null-anchor rows
                // join its own footer entry; one with no panel row here keeps
                // none of this, rather than growing a section just to show it.
                const omittedHere =
                  value.panel.length === 0
                    ? undefined
                    : placed.omitted.find((entry) => entry.entryId === entryId);
                const unanchoredHere =
                  value.panel.length === 0
                    ? []
                    : placed.unanchored
                        .filter((entry) => entry.entryId === entryId)
                        .flatMap(({ cell }) =>
                          cell.rows.map((row) => ({
                            ...row,
                            id: `unanchored:${cell.id}:${row.id}`,
                          })),
                        );
                return (
                  <ClientRows
                    key={entryId}
                    entryId={entryId}
                    rows={[
                      ...value.panel,
                      ...(omittedHere === undefined
                        ? []
                        : [
                            {
                              id: `omitted:${entryId}`,
                              title: `${String(omittedHere.count)} earlier change${omittedHere.count === 1 ? "" : "s"} omitted`,
                              tone: "muted" as const,
                            },
                          ]),
                      ...unanchoredHere,
                    ]}
                    actions={clientActions}
                    onOpen={onOpen}
                  />
                );
              })}
            </section>
          ) : null}
          <ConversationWaiting clientActions={clientActions} />
          <ConversationComposer
            visitor={visitor}
            textareaRef={textareaRef}
            composerActionVariant={composerActionVariant}
            placeholder={placeholder}
            slash={slash}
            onWaitingChange={onWaitingChange}
          />
        </div>
        {visitor === undefined ? (
          <ConversationInteraction slash={slash} />
        ) : null}
      </div>
    </ParakeetHostFactsContext.Provider>
  );
}

// Distance from the end that still counts as the end of the timeline.
const SCROLL_END_THRESHOLD = 32;
/** How long an upward input may take to move the scroller off the end. */
const LEAVE_END_MS = 250;
/** Keys that scroll a focused timeline up; Space does with Shift. */
const upwardKeys = new Set(["ArrowUp", "PageUp", "Home"]);

const boxOf = (element: HTMLElement | null) =>
  `${String(element?.clientWidth)}x${String(element?.clientHeight)}`;

const noHostFacts: ParakeetHostFacts = {};

const busyStatuses = new Set([
  "cancelling",
  "queued",
  "retrying",
  "sending",
  "streaming",
  "thinking",
  "unknown",
]);

function useBusy() {
  return busyStatuses.has(useStatus().status);
}

/** The browser renderer of Parakeet's open command conversation. */
function ConversationInteraction({
  slash,
}: Readonly<{ slash: SlashCommandController }>) {
  const open = slash.interactions.open;
  return (
    <Dialog
      open={open !== undefined}
      onOpenChange={(next) => {
        if (!next) slash.store.close();
      }}
    >
      <DialogContent
        className="w-[min(32rem,calc(100vw-2rem))] rounded-box bg-base-100 p-md shadow-lg"
        keepMounted={false}
      >
        {open === undefined ? null : (
          <InteractionPanel
            key={open.key}
            host={open.host}
            onClose={slash.store.close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ConversationTimeline({
  deferredQuestions,
  hideSoleAuthor,
  disambiguateAuthors,
  clientActions,
  onOpen,
  focusAfterJump,
  empty,
  retryRuns = true,
  renderToolActions,
  claimsToolMedia,
  renderAssistantAttachment,
  renderUserAttachment,
  formatAssistantText,
}: Pick<
  ParakeetViewProps,
  | "empty"
  | "retryRuns"
  | "renderToolActions"
  | "claimsToolMedia"
  | "renderAssistantAttachment"
  | "renderUserAttachment"
  | "formatAssistantText"
  | "disambiguateAuthors"
> & {
  deferredQuestions: ReactNode;
  hideSoleAuthor: boolean;
  focusAfterJump: RefObject<HTMLTextAreaElement>;
  clientActions: ReturnType<typeof useClientActions>;
  onOpen: ParakeetViewProps["onOpen"];
}) {
  const { modelSetup, connectModel } = useContext(ParakeetHostFactsContext);
  const dismissFailed = useDismissFailedPrompt();
  const composer = useComposer();
  const timelineController = useTimeline();
  const cancelQueued = useCallback(
    (commandId: string) => {
      void timelineController.cancelQueued(commandId);
    },
    [timelineController.cancelQueued],
  );
  const sendNow = useCallback(
    (commandId: string) => {
      void timelineController.sendNow(commandId);
    },
    [timelineController.sendNow],
  );
  const authorNames = useMemo(
    () =>
      authorDisplayNames(
        disambiguateAuthors
          ? [...timelineController.settled, ...timelineController.tail].flatMap(
              (item) => ("author" in item && item.author ? [item.author] : []),
            )
          : [],
      ),
    [disambiguateAuthors, timelineController.settled, timelineController.tail],
  );
  // One human wrote every prompt: the label would only name the reader.
  const soleAuthor = useMemo(() => {
    if (!hideSoleAuthor) return false;
    const humans = new Set<string>();
    for (const item of [
      ...timelineController.settled,
      ...timelineController.tail,
    ])
      if (
        item.kind === "user_message" &&
        item.author !== undefined &&
        item.author.kind !== "agent"
      )
        humans.add(item.author.id);
    return humans.size <= 1;
  }, [hideSoleAuthor, timelineController.settled, timelineController.tail]);
  const lastRunItem = useMemo(
    () =>
      timelineController.settled.filter((item) => !isRunFreeLine(item)).at(-1),
    [timelineController.settled],
  );
  const contributions = useClientContributions();
  const placed = placeClientTimeline(
    contributions,
    timelineController.commandAnchors,
    timelineController.positionAnchors,
  );
  const before = placed.before.map(({ entryId, cell }) => (
    <ClientRows
      key={`${entryId}:${cell.id}`}
      entryId={entryId}
      rows={cell.rows}
      actions={clientActions}
      onOpen={onOpen}
    />
  ));
  // View-only: kept above the virtualizer so off-screen groups remember it.
  const [toolDisclosure, setToolDisclosure] = useState(initialToolDisclosure);
  const toggleTool = useCallback((id: string, defaultOpen: boolean) => {
    setToolDisclosure((current) => toggleDisclosure(current, id, defaultOpen));
  }, []);
  const sessionStatus = useStatus();
  const { viewState } = sessionStatus;
  const creditWait = useCreditWaitLine(viewState);
  const liveTurnRunning = turnIsRunning(viewState.kind);
  const retriedCalls = useMemo(
    () => retriedCallsFor(timelineController, liveTurnRunning),
    [timelineController, liveTurnRunning],
  );
  const scrollerRef = useRef<HTMLDivElement>(null);
  // Where the scroller last was, by a report of the browser or a write of the
  // list itself, so that such a write never looks like the reader's move.
  const previousScrollTop = useRef<number | undefined>(undefined);
  // The viewport's shape, and whether it changed since the last frame: the
  // browser then moves the scroller by itself to keep it within its content.
  const viewport = useRef<{ box?: string; resized: boolean }>({
    resized: false,
  });
  // Set while the reader's upward input is still inside the end: browsers
  // animate it, and a write of the list would cancel that animation.
  const leavingEnd = useRef<
    | {
        from: number;
        jumped: boolean;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined
  >(undefined);
  const [leavingSettled, setLeavingSettled] = useState(0);
  const touchedY = useRef<number | undefined>(undefined);
  const count =
    timelineController.settled.length + timelineController.tail.length;
  const itemAt = useCallback(
    (index: number) =>
      index < timelineController.settled.length
        ? timelineController.settled[index]
        : timelineController.tail[index - timelineController.settled.length],
    [timelineController.settled, timelineController.tail],
  );
  const getItemKey = useTimelineItemKey(
    timelineController.settled,
    timelineController.tail,
  );
  const timeline = useVirtualizer({
    anchorTo: "end",
    count,
    estimateSize: () => 72,
    followOnAppend: "auto",
    getItemKey,
    getScrollElement: () => scrollerRef.current,
    scrollToFn: (offset, options, instance) => {
      // Replacing a pending end target with the reader's current offset must
      // not write that offset again: a DOM write interrupts iOS momentum.
      const scroller = instance.scrollElement;
      if (offset + (options.adjustments ?? 0) === scroller?.scrollTop) return;
      if (leavingEnd.current !== undefined) return;
      elementScroll(offset, options, instance);
      previousScrollTop.current = scroller?.scrollTop;
    },
    // A hidden tab keeps its loaded rows and its last visible viewport.
    observeElementRect: (instance, onRect) =>
      observeElementRect(instance, (rect) => {
        if (rect.height === 0) return;
        const { box: before } = viewport.current;
        const box = boxOf(instance.scrollElement);
        viewport.current.box = box;
        if (before !== undefined && before !== box) {
          viewport.current.resized = true;
          requestAnimationFrame(() => {
            viewport.current.resized = false;
          });
        }
        onRect(rect);
      }),
    initialRect: { height: 800, width: 800 },
    overscan: 6,
    // A last row that grows can leave the scroller a few pixels short of the
    // end before the container catches up; that is still the end.
    scrollEndThreshold: SCROLL_END_THRESHOLD,
    useFlushSync: false,
  });
  const virtualItems = timeline.getVirtualItems();
  // A smooth scroll measures only the rows around its target and never comes
  // back for the others, which would then lie on each other at their estimate.
  const scrolling = timeline.isScrolling;
  useLayoutEffect(() => {
    if (scrolling) return;
    for (const row of timeline.elementsCache.values())
      if (row instanceof HTMLElement && row.isConnected)
        timeline.resizeItem(timeline.indexFromElement(row), row.offsetHeight);
  }, [scrolling, timeline]);
  // The library keeps a scroller near its end there while rows grow, by sizes
  // that are a line or two late, so it would take a reader who just left along.
  const endThreshold = useRef(SCROLL_END_THRESHOLD);
  const holdToEnd = useCallback(
    (held: boolean) => {
      endThreshold.current = held ? SCROLL_END_THRESHOLD : -1;
      timeline.options.scrollEndThreshold = endThreshold.current;
    },
    [timeline],
  );
  // Every render hands the library its options again.
  useLayoutEffect(() => {
    timeline.options.scrollEndThreshold = endThreshold.current;
  });
  const atBottom = timeline.isAtEnd(SCROLL_END_THRESHOLD);
  const [unread, setUnread] = useState(0);
  const lastItem = count > 0 ? itemAt(count - 1)?.id : undefined;
  const observedTail = useRef({ count, lastItem });
  useEffect(() => {
    const previous = observedTail.current;
    observedTail.current = { count, lastItem };
    if (atBottom) setUnread(0);
    else if (previous.lastItem !== undefined && lastItem !== previous.lastItem)
      setUnread((value) => value + Math.max(1, count - previous.count));
  }, [atBottom, count, lastItem]);
  const nearTop = (virtualItems[0]?.index ?? Number.POSITIVE_INFINITY) < 3;
  const {
    hasMoreHistory,
    hasNewerHistory,
    loadingOlderHistory,
    loadOlderHistory,
    loadNewerHistory,
  } = timelineController;
  const requestedAtTop = useRef(false);
  useEffect(() => {
    if (!nearTop) {
      requestedAtTop.current = false;
      return;
    }
    if (hasMoreHistory && !loadingOlderHistory && !requestedAtTop.current) {
      requestedAtTop.current = true;
      loadOlderHistory();
    }
  }, [hasMoreHistory, loadOlderHistory, loadingOlderHistory, nearTop]);

  // Reaching the end of the timeline, however the reader got there (wheel,
  // scrollbar drag or End key), is the choice to follow the latest output:
  // newer pages land below the viewport and the live tail's rows measure
  // after the window resets. Only the reader ends it (wheel up, pointer or a
  // key other than End), never a measurement or a clamped scroll correction.
  // A chat opens at its newest message, also when its rows are already read.
  const followingToLatest = useRef(true);
  useKeptSpace(timeline, scrollerRef, followingToLatest);
  const totalSize = timeline.getTotalSize();
  // A new row reaches past the list until it is measured. The end then comes
  // back, and the browser takes the scroller along before it reports that.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller === null || previousScrollTop.current === undefined) return;
    previousScrollTop.current = Math.min(
      previousScrollTop.current,
      scroller.scrollHeight - scroller.clientHeight,
    );
  }, [totalSize]);
  useEffect(() => {
    if (loadingOlderHistory || leavingEnd.current !== undefined) return;
    // The reader may have left since the render that saw them at the end.
    const atEnd = atBottom && timeline.isAtEnd(SCROLL_END_THRESHOLD);
    if (atEnd) {
      followingToLatest.current = true;
      holdToEnd(true);
    }
    if (atEnd && hasNewerHistory) loadNewerHistory();
    else if (followingToLatest.current) timeline.scrollToEnd();
  }, [
    atBottom,
    count,
    hasNewerHistory,
    holdToEnd,
    leavingSettled,
    loadNewerHistory,
    loadingOlderHistory,
    timeline,
    totalSize,
  ]);

  const stopLeaving = useCallback(() => {
    clearTimeout(leavingEnd.current?.timer);
    leavingEnd.current = undefined;
  }, []);
  useEffect(() => stopLeaving, [stopLeaving]);
  // The browser runs Jump to bottom to its end, also under a reader who
  // scrolls up again; a write of where they are now stops it there.
  const jumping = useRef(false);
  const stopJump = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!jumping.current || scroller === null) return false;
    jumping.current = false;
    followingToLatest.current = false;
    holdToEnd(false);
    const top = scroller.scrollTop;
    timeline.scrollToOffset(top);
    scroller.scrollTo({ behavior: "instant", top });
    return true;
  }, [holdToEnd, timeline]);
  // A held scrollbar moves the scroller by itself until it is let go.
  const scrollbarHeld = useRef(false);
  const readerScrollsUp = useCallback(() => {
    const jumped = stopJump() || leavingEnd.current?.jumped === true;
    // A growing answer leaves a following reader off the end for a moment.
    const atEnd =
      jumped ||
      followingToLatest.current ||
      leavingEnd.current !== undefined ||
      timeline.isAtEnd(SCROLL_END_THRESHOLD);
    followingToLatest.current = false;
    const scroller = scrollerRef.current;
    if (scroller === null || !atEnd) return;
    // Many small steps are one way up, measured from where it began: a
    // browser may already have scrolled when it reports the wheel.
    const from =
      leavingEnd.current?.from ??
      Math.max(scroller.scrollTop, previousScrollTop.current ?? 0);
    stopLeaving();
    const settle = () => {
      if (scrollbarHeld.current && leavingEnd.current !== undefined) {
        leavingEnd.current.timer = setTimeout(settle, LEAVE_END_MS);
        return;
      }
      stopLeaving();
      // The input moved nothing, so the reader is still at the end.
      if (!jumped && scroller.scrollTop >= from)
        followingToLatest.current = true;
      setLeavingSettled((count) => count + 1);
    };
    leavingEnd.current = {
      from,
      jumped,
      timer: setTimeout(settle, LEAVE_END_MS),
    };
  }, [stopJump, stopLeaving, timeline]);

  const jumpToBottom = useCallback(() => {
    stopLeaving();
    setUnread(0);
    previousScrollTop.current = undefined;
    // Each line of a running answer moves the end and restarts a smooth
    // scroll, which then never gets there; following takes over instead.
    if (liveTurnRunning) followingToLatest.current = true;
    jumping.current = true;
    holdToEnd(true);
    timelineController.jumpToLatest();
    timeline.scrollToEnd({ behavior: "smooth" });
  }, [holdToEnd, liveTurnRunning, stopLeaving, timeline, timelineController]);

  return (
    <RetriedCallsContext.Provider value={retriedCalls}>
      <div
        className="prose relative flex min-h-0 flex-1 flex-col"
        // The reading width caps a conversation, not the empty state: its prompt
        // is centred in the pane.
        style={count === 0 ? { maxWidth: "none" } : undefined}
      >
        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {sessionReadout(sessionStatus.status, viewState)}
        </div>
        {sessionStatus.observation.status === "unavailable" ? (
          <div
            className="flex h-8 shrink-0 items-center justify-between gap-2 overflow-hidden px-3 text-xs text-dim"
            role="status"
          >
            <span className="min-w-0 truncate">
              {sessionStatus.observation.reason}
            </span>
            <Button
              variant="outline"
              size="xs"
              onClick={() => void sessionStatus.reconnect()}
              type="button"
            >
              Reconnect now
            </Button>
          </div>
        ) : null}
        <div
          className="min-h-0 flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset caps-focus-color"
          data-chat-scroller
          ref={scrollerRef}
          onScroll={(event) => {
            const scroller = event.currentTarget;
            const top = scroller.scrollTop;
            const resized =
              viewport.current.resized ||
              (viewport.current.box ?? boxOf(scroller)) !== boxOf(scroller);
            const previous = previousScrollTop.current ?? top;
            // The browser moves the scroller back when a row turns out shorter
            // or the window changes shape; that is not the reader leaving.
            // Wheel, touch, keys and scrollbar end following first, so with
            // them the reader always wins.
            const byItself =
              followingToLatest.current &&
              (resized ||
                // Where they were no longer exists.
                previous > scroller.scrollHeight - scroller.clientHeight);
            const movedUp =
              !byItself &&
              previousScrollTop.current !== undefined &&
              top < previousScrollTop.current;
            previousScrollTop.current = top;
            if (
              scroller.scrollHeight - scroller.clientHeight - top <=
              SCROLL_END_THRESHOLD
            )
              jumping.current = false;
            // A clamped correction lands at the end; a scroll up that leaves
            // the end is the reader leaving, whatever input moved it (wheel,
            // scrollbar, keyboard, programmatic), so following must not pull
            // them back when a row later measures.
            if (
              movedUp &&
              scroller.scrollHeight - scroller.clientHeight - top >
                SCROLL_END_THRESHOLD
            ) {
              followingToLatest.current = false;
              holdToEnd(false);
              // The answer may have grown under a first small step; the list
              // still sees that reader at its end, so wait for the next one.
              const { from } = leavingEnd.current ?? { from: Infinity };
              if (from - top > SCROLL_END_THRESHOLD) stopLeaving();
              else readerScrollsUp();
              // Supersede an indexed end scroll that is still reconciling.
              // Otherwise appending a row changes its old target and replays
              // that scroll after the reader has already left the end.
              timeline.scrollToOffset(top);
            }
            // Scrolling up is the reader's only while they are not following:
            // a correction the library makes while following is not.
            if (!followingToLatest.current && movedUp)
              timelineController.pinVisibleHistory();
          }}
          onKeyDown={(event) => {
            if (
              upwardKeys.has(event.key) ||
              (event.key === " " && event.shiftKey)
            )
              readerScrollsUp();
            else if (event.key !== "End") followingToLatest.current = false;
          }}
          onPointerCancel={() => {
            scrollbarHeld.current = false;
          }}
          onPointerDown={(event) => {
            // Only its scrollbar is the scroller's own.
            scrollbarHeld.current = event.target === event.currentTarget;
            if (scrollbarHeld.current) readerScrollsUp();
            stopJump();
            followingToLatest.current = false;
          }}
          onPointerUp={() => {
            scrollbarHeld.current = false;
          }}
          onTouchStart={(event) => {
            touchedY.current = event.touches[0]?.clientY;
          }}
          onTouchMove={(event) => {
            const y = event.touches[0]?.clientY;
            // A finger going down pulls older messages into view.
            if (
              y !== undefined &&
              touchedY.current !== undefined &&
              y > touchedY.current
            )
              readerScrollsUp();
            touchedY.current = y;
          }}
          onWheel={(event) => {
            const scroller = scrollerRef.current;
            if (scroller === null || loadingOlderHistory) return;
            if (event.deltaY < 0) {
              readerScrollsUp();
              timelineController.pinVisibleHistory();
            }
            if (event.deltaY < 0 && scroller.scrollTop <= 1 && hasMoreHistory)
              loadOlderHistory();
            if (
              event.deltaY > 0 &&
              scroller.scrollTop + scroller.clientHeight >=
                scroller.scrollHeight - 1 &&
              hasNewerHistory
            )
              loadNewerHistory();
          }}
          style={{ overscrollBehavior: "contain" }}
        >
          {count > 0 ? (
            <div
              className="relative w-full"
              style={{
                // One gap: the 8px composer inset. It must not depend on whether
                // the scroller is at the end, or following would move the end
                // away from the reader.
                height: `${String(totalSize + 8)}px`,
              }}
            >
              {virtualItems.map((virtualItem) => {
                const item = itemAt(virtualItem.index);
                if (item === undefined) return null;
                return (
                  <div
                    data-index={virtualItem.index}
                    data-parakeet-entry={
                      item.kind === "user_message" ? "user" : item.kind
                    }
                    data-parakeet-id={item.id}
                    data-status={
                      item.kind === "assistant_message"
                        ? item.isError
                          ? "error"
                          : undefined
                        : item.kind === "compaction_divider" ||
                            item.kind === "compaction_notice"
                          ? undefined
                          : item.status
                    }
                    data-tone={
                      item.kind === "assistant_message" && item.isError
                        ? "error"
                        : undefined
                    }
                    key={virtualItem.key}
                    ref={timeline.measureElement}
                    style={{
                      left: 0,
                      position: "absolute",
                      top: 0,
                      transform: `translateY(${String(virtualItem.start)}px)`,
                      width: "100%",
                    }}
                  >
                    {virtualItem.index === 0 ? before : null}
                    <TimelineItem
                      item={
                        soleAuthor &&
                        item.kind === "user_message" &&
                        item.author?.kind !== "agent"
                          ? { ...item, author: undefined }
                          : "author" in item &&
                              item.author &&
                              authorNames.has(item.author.id)
                            ? {
                                ...item,
                                author: {
                                  ...item.author,
                                  name:
                                    authorNames.get(item.author.id) ??
                                    item.author.name,
                                },
                              }
                            : item
                      }
                      onDismissFailed={dismissFailed}
                      onRetry={
                        virtualItem.index === count - 1 &&
                        ((composer.failure === "failed" && retryRuns) ||
                          composer.failure === "admission")
                          ? composer.retry
                          : undefined
                      }
                      onCancelQueued={cancelQueued}
                      onSendNow={sendNow}
                      cancellingQueued={timelineController.cancellingQueued}
                      onToggleTool={toggleTool}
                      renderToolActions={renderToolActions}
                      claimsToolMedia={claimsToolMedia}
                      renderAssistantAttachment={renderAssistantAttachment}
                      renderUserAttachment={renderUserAttachment}
                      formatAssistantText={formatAssistantText}
                      toolDisclosure={toolDisclosure}
                    />
                    {virtualItem.index === count - 1 ? (
                      <RunStopped
                        failure={composer.failure}
                        cause={
                          viewState.kind === "error"
                            ? viewState.cause
                            : undefined
                        }
                        lastItem={lastRunItem ?? item}
                        onRetry={retryRuns ? composer.retry : undefined}
                      />
                    ) : null}
                    {placed.after.get(item.id)?.map(({ entryId, cell }) => (
                      <ClientRows
                        key={`${entryId}:${cell.id}`}
                        entryId={entryId}
                        rows={cell.rows}
                        actions={clientActions}
                        onOpen={onOpen}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          ) : before.length > 0 ? (
            before
          ) : hasMoreHistory || modelSetup?.state === "missing" ? null : (
            (empty ?? <ConversationStarters />)
          )}
          {deferredQuestions}
          {modelSetup?.state === "missing" ? (
            <div
              className={`flex items-center justify-center p-6 ${count === 0 ? "h-full" : "min-h-64"}`}
            >
              <SetupNotice
                need="No model connected"
                cause="Agents need a model to reply."
                fix={{
                  ...modelSetup.fix,
                  icon: <KeyRound />,
                  ...(connectModel !== undefined && {
                    onSelect: () => {
                      // A message that failed for want of a model goes again.
                      void goOnOnceConnected(
                        connectModel,
                        composer.failure === "failed" && retryRuns
                          ? composer.retry
                          : undefined,
                      );
                    },
                  }),
                }}
                variant="panel"
              />
            </div>
          ) : null}
        </div>
        <TurnProgress
          step={turnStep(
            viewState,
            count === 0 ? undefined : itemAt(count - 1),
            creditWait,
          )}
        />
        {count > 0 ? (
          <ScrollToBottomBlob
            direction="forward"
            unread={unread}
            focusAfterJump={focusAfterJump}
            onJump={jumpToBottom}
            scrollerRef={scrollerRef}
          />
        ) : null}
      </div>
    </RetriedCallsContext.Provider>
  );
}

type TurnStep = Readonly<{
  kind: ParakeetSessionViewState["kind"];
  words: string;
}>;

/**
 * A plain running or queued turn is the composer's dot, and a waiting message
 * says so in its own row; only these steps add words.
 */
function turnStep(
  viewState: ParakeetSessionViewState,
  lastItem: TimelineRow | undefined,
  creditWait: string | undefined,
): TurnStep | undefined {
  switch (viewState.kind) {
    case "compacting":
      return { kind: "compacting", words: "Compacting conversation…" };
    case "retrying":
      return {
        kind: "retrying",
        words: retryLine(viewState, lastItem, creditWait),
      };
    case "cancelling":
      return { kind: "cancelling", words: "Stopping…" };
    default:
      return undefined;
  }
}

/** The line under the timeline; a step too short to read never takes one. */
function TurnProgress({ step }: Readonly<{ step: TurnStep | undefined }>) {
  const shown = useQuietSign(step !== undefined);
  // A step that ends keeps its words for as long as its line stays.
  const last = useRef(step);
  if (step !== undefined) last.current = step;
  if (!shown || last.current === undefined) return null;
  return (
    <div
      role="status"
      data-turn-step={last.current.kind}
      className="parakeet-turn-progress"
    >
      {last.current.words}
    </div>
  );
}

/** The wait before another try. The failed reply above it already says why. */
function retryLine(
  retry: Extract<ParakeetSessionViewState, { kind: "retrying" }>,
  lastItem: TimelineRow | undefined,
  creditWait: string | undefined,
): string {
  if (creditWait !== undefined) return `${creditWait} Stop ends the wait.`;
  const progress = `Trying again (${String(retry.attempt)} of ${String(retry.maxAttempts)})…`;
  if (lastItem?.kind === "assistant_message" && lastItem.isError)
    return progress;
  const cause = /[.!?…]$/u.test(retry.cause) ? retry.cause : `${retry.cause}.`;
  return `${cause} ${progress}`;
}

const cancelledMessage =
  "The run was cancelled. Send a new prompt when you’re ready.";

type TimelineRow = ReturnType<typeof useTimeline>["settled"][number];

/** Whether a person said this in the conversation without starting a run. */
function isRunFreeLine(item: TimelineRow): boolean {
  if (item.kind === "assistant_message") return item.commandId === undefined;
  return (
    item.kind === "user_message" &&
    item.status === "confirmed" &&
    item.commandId === item.id
  );
}

/**
 * A run that ended with no failed row of its own to show it, said once, in the
 * thread where it stopped. A failed row or prompt already carries its own line.
 */
function RunStopped({
  failure,
  cause,
  lastItem,
  onRetry,
}: Readonly<{
  failure: ReturnType<typeof useComposer>["failure"];
  /** The Session's own diagnostic for the stop, when it names one. */
  cause: string | undefined;
  /** The last item that belongs to a run; a person's line after it says nothing about the run. */
  lastItem: TimelineRow;
  onRetry: (() => void) | undefined;
}>) {
  if (failure === undefined || failure === "admission") return null;
  if (
    failure === "failed" &&
    lastItem.kind === "assistant_message" &&
    lastItem.isError
  )
    return null;
  // A cancelled run's assistant row already says so.
  if (
    failure === "cancelled" &&
    lastItem.kind === "assistant_message" &&
    lastItem.isError
  )
    return null;
  // A bare `area:reason` code never reaches the thread.
  const message =
    failure === "cancelled"
      ? cancelledMessage
      : runStopSentence({
          cause,
          reference:
            ("commandId" in lastItem ? lastItem.commandId : undefined) ??
            lastItem.id,
        });
  return (
    <div className="px-3">
      <FailureLine
        size="xs"
        message={message}
        role="alert"
        {...(failure === "cancelled" || onRetry === undefined
          ? {}
          : { onRetry, retryAriaLabel: "Retry prompt" })}
      />
    </div>
  );
}

/** The empty conversation: host starters as rows, then writing a message. */
function ConversationStarters() {
  const { starters } = useContext(ParakeetHostFactsContext);
  const composer = useComposer();
  const chosen = starters ?? [];
  return (
    <div className="flex h-full min-h-0">
      <EmptyState
        variant="list"
        title="No messages yet"
        description={
          chosen.length > 0
            ? "Pick a starter, or write your own message."
            : undefined
        }
        actionList={chosen.slice(0, 3).map((prompt) => ({
          label: `Try “${prompt}”`,
          icon: <Sparkles />,
          onSelect: () => {
            // Same path as typing it: the draft is the prompt, then it sends.
            composer.setDraft(prompt);
            composer.send();
          },
        }))}
      />
    </div>
  );
}

/** Independently contributed waiting controls; queued messages stay in the transcript. */
function ConversationWaiting({
  clientActions,
}: Readonly<{ clientActions: ReturnType<typeof useClientActions> }>) {
  const { viewState } = useStatus();
  const contributions = useClientContributions();
  const extensionWaiting =
    viewState.kind === "idle"
      ? contributions.find(({ value }) => value.waiting !== null)
      : undefined;
  return (
    <>
      {extensionWaiting?.value.waiting === undefined ||
      extensionWaiting.value.waiting === null ? null : (
        <div className="flex items-center gap-2 px-3 text-xs">
          <span>{extensionWaiting.value.waiting.summary}</span>
          <Button
            size="xs"
            variant="outline"
            disabled={
              !clientActions.enabled ||
              clientActions.state.get(extensionWaiting.value.waiting.cancel)
                ?.pending === true
            }
            onClick={() => {
              if (extensionWaiting.value.waiting !== null)
                void clientActions.execute(
                  extensionWaiting.entryId,
                  extensionWaiting.value.waiting.cancel,
                  true,
                );
            }}
          >
            {extensionWaiting.value.waiting.cancel.label}
          </Button>
        </div>
      )}
    </>
  );
}

/** The Session's file upload, once its host says it takes files. */
function useSessionUpload(wanted: boolean): SessionUpload | undefined {
  const session = useParakeetSession();
  const offered = useQuery({
    queryKey: ["parakeet-uploads", session.address],
    queryFn: async () => (await session.uploads?.()) ?? null,
    enabled: wanted && session.uploads !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
  return offered.data ?? undefined;
}

function ConversationComposer({
  visitor,
  textareaRef,
  composerActionVariant,
  placeholder,
  slash,
  onWaitingChange,
}: Pick<
  ParakeetViewProps,
  "visitor" | "composerActionVariant" | "placeholder" | "onWaitingChange"
> &
  Readonly<{
    slash: SlashCommandController;
    textareaRef: RefObject<HTMLTextAreaElement>;
  }>) {
  const hostFacts = useContext(ParakeetHostFactsContext);
  const composer = useComposer();
  const upload = useSessionUpload(visitor === undefined);
  const sessionStatus = useStatus();
  const contributions = useClientContributions();
  const timeline = useTimeline();
  useEffect(() => {
    if (composer.failure !== undefined) textareaRef.current?.focus();
  }, [composer.failure, textareaRef]);
  const interactions = useParakeetInteractions();
  const abort = useCallback(() => {
    composer.cancel().catch((cause: unknown) => {
      reportFailure("stop current turn", cause);
      interactions.toast({
        variant: "error",
        message: stopFailureMessage(cause),
      });
    });
  }, [composer.cancel, interactions]);
  // A prompt refused for holding a key links to the host's existing key
  // settings (Model keys); the Vault page takes this over when it exists.
  const openKeySettings = hostFacts.modelSetup?.fix.onSelect;
  useParakeetKeySettings(
    useMemo(
      () =>
        openKeySettings === undefined
          ? undefined
          : { label: "Add it in settings", onSelect: openKeySettings },
      [openKeySettings],
    ),
  );
  // With no model a message waits in the box while the host's window asks for
  // one. Once connected it goes out; closed without, it is still there.
  const latest = useRef(slash);
  latest.current = slash;
  const connect =
    hostFacts.modelSetup?.state === "missing"
      ? hostFacts.connectModel
      : undefined;
  // Only an open item a person must answer waits on you, as in the TUI.
  const waitingOnYou =
    slash.awaiting.total > 0 ||
    slash.interactions.approvals.cards.length > 0 ||
    contributions.some(({ value }) =>
      value.panel.some(
        (row) => row.tone === "attention" && (row.actions?.length ?? 0) > 0,
      ),
    );
  useEffect(() => {
    onWaitingChange?.(waitingOnYou);
  }, [onWaitingChange, waitingOnYou]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A host with no window of its own to connect one leaves it to the card.
  if (hostFacts.modelSetup?.state === "missing" && connect === undefined)
    return null;
  const whenConnected = (send: (from: typeof slash) => void) => {
    // A command runs in the chat itself and needs no model.
    if (connect === undefined || composer.draft.trimStart().startsWith("/")) {
      send(slash);
      return;
    }
    if (
      composer.draft.trim() === "" &&
      (composer.images?.length ?? 0) === 0 &&
      composer.files.length === 0
    )
      return;
    void goOnOnceConnected(connect, () => {
      if (mounted.current) send(latest.current);
    });
  };
  const composerProps: ChatComposerProps = {
    queuedRecall: visitor === undefined ? composer : undefined,
    attachments:
      upload === undefined
        ? undefined
        : {
            files: composer.files,
            onAttach: (files) => {
              composer.attachFiles({
                files,
                upload,
                addCredit: hostFacts.addCredit,
              });
            },
            onRemove: composer.removeFile,
          },
    onImagesChange: visitor === undefined ? composer.setImages : undefined,
    statusChips: contributions
      .flatMap(({ value }) => value.chips)
      .sort((left, right) => left.order - right.order)
      .map(({ row }) => row.title),
    actionVariant: composerActionVariant,
    draft: composer.draft,
    admissionError: composer.admissionError,
    onAbort: abort,
    onChange: composer.setDraft,
    onSend: (delivery) => {
      whenConnected((from) => {
        from.submit(delivery);
      });
    },
    onSendNow:
      visitor === undefined
        ? () => {
            whenConnected((from) => {
              from.submitNow();
            });
          }
        : undefined,
    slash: visitor === undefined ? slash : undefined,
    placeholder:
      visitor === undefined ? placeholder : `Ask ${visitor.agentName}…`,
    showFooter: visitor === undefined,
    status: sessionStatus.status,
    viewState: sessionStatus.viewState,
    waitingOnYou,
    textareaRef,
    model: composerModel(hostFacts, timeline),
    usage: timeline.usage,
    context: sessionStatus.context,
  };
  return <ChatComposer {...composerProps} />;
}

/** Standalone typed composer and exact-message timeline. */
export function Parakeet({
  authorOf,
  hideSoleAuthor,
  disambiguateAuthors,
  visitor,
  markdownPolicy = "session",
  composerActionVariant,
  retryRuns,
  empty,
  hostFacts,
  session,
  clients,
  renderToolActions,
  claimsToolMedia,
  renderAssistantAttachment,
  renderUserAttachment,
  formatAssistantText,
  commands,
  onLink,
  onOpen,
  onToast,
  onAgentRenamed,
}: ParakeetProps): ReactElement {
  return (
    <MarkdownPolicyContext.Provider value={markdownPolicy}>
      <ParakeetProvider
        session={session}
        clients={clients}
        authorOf={authorOf}
        onToast={onToast}
      >
        <ParakeetView
          hideSoleAuthor={hideSoleAuthor}
          disambiguateAuthors={disambiguateAuthors}
          visitor={visitor}
          composerActionVariant={composerActionVariant}
          retryRuns={retryRuns}
          empty={empty}
          hostFacts={hostFacts}
          renderToolActions={renderToolActions}
          claimsToolMedia={claimsToolMedia}
          renderAssistantAttachment={renderAssistantAttachment}
          renderUserAttachment={renderUserAttachment}
          formatAssistantText={formatAssistantText}
          commands={commands}
          onLink={onLink}
          onOpen={onOpen}
          onAgentRenamed={onAgentRenamed}
        />
      </ParakeetProvider>
    </MarkdownPolicyContext.Provider>
  );
}
