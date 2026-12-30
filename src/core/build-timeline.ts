import {
  noAuthor,
  type ParakeetAuthor,
  type ParakeetAuthorOf,
} from "./author-labels.js";
import { messageMedia, messageNotice } from "@fungi.computer/agar/agents";
import { assistantTextBlocks } from "@fungi.computer/mule/assistant-text";
import {
  heldCreditReason,
  type SessionActivity,
  type SessionCompactionMarker,
  type SessionCompactionNotice,
  type SessionMessage,
  type SessionPendingPrompt,
  type SessionProgress,
} from "@fungi.computer/session-wire";

import type {
  AssistantMessageItem,
  LocalPromptAdmission,
  ProjectedItem,
  TimelineItem,
  ToolItem,
  UserMessageItem,
} from "../store/types.js";
import { completedMessageIds } from "./session-projection.js";
import { ToolArgumentsSchema } from "./tool-contract.js";
import { assistantMessageVisible } from "./assistant-visibility.js";
import { groupToolCalls } from "./tool-groups.js";

/**
 * One ordering source feeding the durable timeline: an exact message, a
 * compaction divider, or a compaction notice. Markers sort immediately
 * before the message at the same `sequence` (tie 0 beats tie 1 beats tie 2),
 * matching the Woodstock boundary they mark; a notice sits at its own entry's
 * sequence, like a message.
 */
type TimelineSource =
  | Readonly<{
      sequence: number;
      tie: 0;
      kind: "marker";
      marker: SessionCompactionMarker;
    }>
  | Readonly<{
      sequence: number;
      tie: 1;
      kind: "message";
      message: SessionMessage;
    }>
  | Readonly<{
      sequence: number;
      tie: 2;
      kind: "notice";
      notice: SessionCompactionNotice;
    }>;

function orderedSources(
  messages: readonly SessionMessage[],
  compactions: readonly SessionCompactionMarker[],
  notices: readonly SessionCompactionNotice[],
): readonly TimelineSource[] {
  const sources: TimelineSource[] = [
    ...messages.map((message): TimelineSource => ({
      sequence: message.sequence,
      tie: 1,
      kind: "message",
      message,
    })),
    ...compactions.map((marker): TimelineSource => ({
      sequence: marker.sequence,
      tie: 0,
      kind: "marker",
      marker,
    })),
    ...notices.map((notice): TimelineSource => ({
      sequence: notice.sequence,
      tie: 2,
      kind: "notice",
      notice,
    })),
  ];
  return sources.sort(
    (left, right) => left.sequence - right.sequence || left.tie - right.tie,
  );
}

export type TimelineProjection = Readonly<{
  items: readonly TimelineItem[];
  model?: Readonly<{ model: string; provider: string }>;
  /** Committed position of the newest assistant model. */
  modelSequence?: number | undefined;
  usage?: Readonly<{ cost: number; tokens: number }>;
}>;

/**
 * The client request identity of a prompt this composer submitted, by its
 * owner-issued command, so one row keeps its identity from submit to durable.
 */
export type PromptRequestIdOf = (commandId: string) => string | undefined;

const noRequestId: PromptRequestIdOf = () => undefined;

/** Carry a local prompt's request identity onto its owner-reported row. */
function withRequestId(
  item: UserMessageItem,
  requestId: string | undefined,
): UserMessageItem {
  return requestId === undefined ? item : { ...item, requestId };
}

export type DurableTimelineProjection = TimelineProjection &
  Readonly<{
    completedMessageIds: ReadonlySet<string>;
    commandIds: ReadonlySet<string>;
    requestIds: ReadonlySet<string>;
    positionAnchors: ReadonlyMap<number, string | null>;
    commandAnchors: ReadonlyMap<string, string>;
    /** The active run waits for a tool call and reads nothing until it ends. */
    awaitsCommand: boolean;
  }>;

function userText(
  content: Extract<SessionMessage["value"], { role: "user" }>["content"],
): string {
  return Array.isArray(content)
    ? content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
    : content;
}

function toolItem(
  call: Extract<
    Extract<SessionMessage["value"], { role: "assistant" }>["content"][number],
    { type: "toolCall" }
  >,
  startedAt: number,
): ToolItem {
  return {
    args: ToolArgumentsSchema.parse(call.arguments),
    id: call.id,
    kind: "tool",
    name: call.name,
    startedAt,
    status: "unknown",
  };
}

function progressItem(
  progress: SessionProgress,
  runCommandId: string | undefined,
): AssistantMessageItem {
  const base: AssistantMessageItem = {
    id: progress.messageId,
    kind: "assistant_message",
    pending: true,
    text: `${progress.textTruncated ? "…" : ""}${progress.text}`,
  };
  // Progress names no run of its own; the running queue entry does, so a reply
  // streaming into a run in progress reads as that run's output.
  const named =
    runCommandId === undefined ? base : { ...base, commandId: runCommandId };
  return progress.thinking === ""
    ? named
    : {
        ...named,
        thinking: `${progress.thinkingTruncated ? "…" : ""}${progress.thinking}`,
      };
}

type AssistantProjection = Readonly<{
  items: readonly ProjectedItem[];
  model: NonNullable<TimelineProjection["model"]>;
  usage: NonNullable<TimelineProjection["usage"]>;
}>;

type AssistantBlocks = Readonly<{
  text: readonly string[];
  thinking: readonly string[];
  tools: readonly ToolItem[];
}>;

function collectAssistantBlocks(
  value: Extract<SessionMessage["value"], { role: "assistant" }>,
): AssistantBlocks {
  const thinking: string[] = [];
  const tools: ToolItem[] = [];
  const text = [...assistantTextBlocks(value.content)];
  for (const block of value.content) {
    // Redacted reasoning carries a placeholder, not text a reader can read.
    if (block.type === "thinking" && block.redacted !== true)
      thinking.push(block.thinking);
    if (block.type === "toolCall") tools.push(toolItem(block, value.timestamp));
  }
  return { text, thinking, tools };
}

/** Models paid with Fungi credit: `@fungi` in the Hub, `fungi` in a local app. */
const creditProviders: ReadonlySet<string> = new Set(["@fungi", "fungi"]);
const stoppedOnCredit =
  "The model still finishes a stopped answer, and your credit pays for all of it.";

function assistantMessageItem(
  id: string,
  value: Extract<SessionMessage["value"], { role: "assistant" }>,
  blocks: AssistantBlocks,
): AssistantMessageItem | undefined {
  // The status says the run waits; the thread has nothing to say about it.
  if (value.stopReason === "error" && value.errorMessage === heldCreditReason)
    return undefined;
  const chargedInFull =
    value.stopReason === "aborted" && creditProviders.has(value.provider);
  if (
    !chargedInFull &&
    blocks.text.length === 0 &&
    blocks.thinking.length === 0 &&
    blocks.tools.length > 0
  )
    return undefined;

  const item: AssistantMessageItem = {
    id,
    // Text kept from a stopped answer is the answer so far, not a failure.
    isError:
      value.stopReason === "error" ||
      (value.stopReason === "aborted" && blocks.text.length === 0),
    kind: "assistant_message",
    pending: false,
    at: value.timestamp,
    text:
      blocks.text.length === 0
        ? value.stopReason === "error"
          ? (value.errorMessage ?? "This run couldn’t finish.")
          : value.stopReason === "aborted"
            ? "The run was cancelled."
            : ""
        : blocks.text.join(""),
    ...(value.stopReason === "error" &&
      value.modelFailure !== undefined && { modelFailure: value.modelFailure }),
    usage: {
      cost: value.usage.cost.total,
      tokens: value.usage.totalTokens,
    },
  };
  const withProviderError =
    value.stopReason === "error" && value.providerError !== undefined
      ? {
          ...item,
          text: value.errorMessage ?? "This run couldn’t finish.",
          providerError: value.providerError,
        }
      : item;
  const withDetail =
    value.stopReason === "error" &&
    value.providerError !== undefined &&
    blocks.text.length > 0
      ? {
          ...withProviderError,
          errorDetail: blocks.text.join("").slice(0, 160),
        }
      : chargedInFull
        ? { ...withProviderError, errorDetail: stoppedOnCredit }
        : withProviderError;
  return blocks.thinking.length === 0
    ? withDetail
    : { ...withDetail, thinking: blocks.thinking.join("\n") };
}

/** Presentation-only folding; durable messages and their raw evidence remain intact. */
function collapseProviderErrors(
  rows: readonly TimelineItem[],
  breakBefore: ReadonlySet<string>,
) {
  const items: TimelineItem[] = [];
  const aliases = new Map<string, string>();
  for (const row of rows) {
    const prior = items.at(-1);
    if (
      !breakBefore.has(row.id) &&
      row.kind === "assistant_message" &&
      row.isError &&
      prior?.kind === "assistant_message" &&
      prior.isError &&
      // Error-only turns repeat too: a provider detail is not required to fold.
      (row.providerError === undefined) ===
        (prior.providerError === undefined) &&
      row.modelFailure?.provider === prior.modelFailure?.provider &&
      row.modelFailure?.cause.code === prior.modelFailure?.cause.code &&
      row.text === prior.text &&
      row.errorDetail === prior.errorDetail &&
      row.thinking === prior.thinking &&
      row.author?.id === prior.author?.id &&
      row.author?.name === prior.author?.name
    ) {
      items[items.length - 1] = {
        ...prior,
        repeatCount: (prior.repeatCount ?? 1) + 1,
        // Details show the latest response, including its request id.
        ...(row.providerError !== undefined && {
          providerError: row.providerError,
        }),
        ...(row.modelFailure !== undefined && {
          modelFailure: row.modelFailure,
        }),
      };
      aliases.set(row.id, prior.id);
    } else items.push(row);
  }
  return { items, aliases };
}

function projectAssistant(
  id: string,
  value: Extract<SessionMessage["value"], { role: "assistant" }>,
  author?: ParakeetAuthor,
  commandId?: string,
): AssistantProjection {
  const blocks = collectAssistantBlocks(value);
  const message = assistantMessageItem(id, value, blocks);
  // The work that produced these rows, so a turn can follow the Agent's run.
  const named = <Item extends object>(item: Item): Item =>
    commandId === undefined ? item : { ...item, commandId };
  const tools = blocks.tools.map(named);
  return {
    items:
      message === undefined ? tools : [named({ ...message, author }), ...tools],
    model: { model: value.model, provider: value.provider },
    usage: { cost: value.usage.cost.total, tokens: value.usage.totalTokens },
  };
}

function appendAssistant(
  items: ProjectedItem[],
  toolIndexes: Map<string, number>,
  assistant: AssistantProjection,
): void {
  for (const item of assistant.items) {
    if (item.kind === "tool") toolIndexes.set(item.id, items.length);
    items.push(item);
  }
}

/** A call the Agent was told goes on: its result is still to come. */
function continueTool(
  items: ProjectedItem[],
  toolIndexes: ReadonlyMap<string, number>,
  toolCallId: string,
): void {
  const toolIndex = toolIndexes.get(toolCallId);
  if (toolIndex === undefined) return;
  const tool = items[toolIndex];
  if (tool?.kind === "tool") items[toolIndex] = { ...tool, status: "running" };
}

function completeTool(
  items: ProjectedItem[],
  toolIndexes: ReadonlyMap<string, number>,
  value: Extract<SessionMessage["value"], { role: "toolResult" }>,
  data: SessionMessage["data"],
): void {
  const toolIndex = toolIndexes.get(value.toolCallId);
  if (toolIndex === undefined) return;
  const tool = items[toolIndex];
  if (tool?.kind !== "tool") return;
  items[toolIndex] = {
    ...tool,
    result: value,
    data,
    status: value.isError ? "error" : "completed",
  };
}

/**
 * Project one durable Session revision into timeline rows, folding consecutive
 * tool calls into groups. `compactions` places one divider row immediately
 * before the message it marks; `notices` places a short row at a compaction
 * that changed nothing. The model's own context is unaffected by this purely
 * client-side projection.
 */
export function buildDurableTimeline(
  messages: readonly SessionMessage[],
  compactions: readonly SessionCompactionMarker[] = [],
  activity?: SessionActivity,
  authorOf: ParakeetAuthorOf = noAuthor,
  requestIdOf: PromptRequestIdOf = noRequestId,
  notices: readonly SessionCompactionNotice[] = [],
  positions: readonly number[] = [],
  shown: (item: TimelineItem) => boolean = () => true,
): DurableTimelineProjection {
  const items: ProjectedItem[] = [];
  const toolIndexes = new Map<string, number>();
  const commandIds = new Set<string>();
  const itemSequences = new Map<string, number>();
  const itemCommands = new Map<string, Set<string>>();
  let awaitsCommand = false;
  let model: TimelineProjection["model"];
  let modelSequence: number | undefined;
  let tokens = 0;
  let cost = 0;

  for (const source of orderedSources(messages, compactions, notices)) {
    if (source.kind === "marker") {
      itemSequences.set(source.marker.id, source.sequence);
      items.push({
        id: source.marker.id,
        kind: "compaction_divider",
        at: source.marker.at,
        tokensBefore: source.marker.tokensBefore,
        tokensAfter: source.marker.tokensAfter,
      });
      continue;
    }
    if (source.kind === "notice") {
      itemSequences.set(source.notice.id, source.sequence);
      items.push({
        id: source.notice.id,
        kind: "compaction_notice",
        at: source.notice.at,
        trigger: source.notice.trigger,
        result: source.notice.result,
        diagnostic: source.notice.diagnostic,
      });
      continue;
    }
    const message = source.message;
    const value = message.value;
    if (message.commandId !== null) commandIds.add(message.commandId);
    const firstItem = items.length;
    switch (value.role) {
      case "system":
        // Model context is retained on the wire, never displayed as a message.
        break;
      case "user": {
        const commandId = message.commandId ?? message.id;
        const confirmed: UserMessageItem = {
          id: message.id,
          kind: "user_message",
          commandId,
          status: "confirmed",
          at: value.timestamp,
          text: messageNotice(message.meta) ?? userText(value.content),
          pictures: Array.isArray(value.content)
            ? value.content.filter((part) => part.type === "image").length
            : 0,
          author: authorOf(message.meta),
          origin: message.origin,
          media: messageMedia(message.meta),
        };
        items.push(
          withRequestId(confirmed, message.requestId ?? requestIdOf(commandId)),
        );
        break;
      }
      case "assistant": {
        const assistant = projectAssistant(
          message.id,
          value,
          authorOf(message.meta),
          message.commandId ?? undefined,
        );
        // The host words some lines itself; no model wrote those.
        if (value.api !== "operator") {
          model = assistant.model;
          modelSequence = message.sequence;
        }
        tokens += assistant.usage.tokens;
        cost += assistant.usage.cost;
        appendAssistant(items, toolIndexes, assistant);
        break;
      }
      case "toolResult":
        if (message.continues !== true)
          completeTool(items, toolIndexes, value, message.data);
        // Without its run the call is over, and its result never arrived.
        else if (
          activity?.queue.state === "running" &&
          activity.queue.commandId === message.commandId
        )
          continueTool(items, toolIndexes, value.toolCallId);
        if (message.commandId !== null) {
          const commands =
            itemCommands.get(value.toolCallId) ?? new Set<string>();
          commands.add(message.commandId);
          itemCommands.set(value.toolCallId, commands);
        }
        break;
    }
    for (const item of items.slice(firstItem))
      itemSequences.set(item.id, source.sequence);
    if (message.commandId !== null) {
      for (const item of items.slice(firstItem))
        itemCommands.set(item.id, new Set([message.commandId]));
    }
  }

  // A durable call without a result is not evidence that it still runs.
  // Only the current command's last matching call can borrow live tool activity.
  const queue = activity?.queue;
  if (queue?.state === "running" && activity?.activeTool !== null) {
    let currentCommand = false;
    let toolIndex = -1;
    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      if (item?.kind === "user_message") {
        currentCommand = item.commandId === queue.commandId;
        if (currentCommand) toolIndex = -1;
      }
      if (
        currentCommand &&
        item?.kind === "tool" &&
        item.status === "unknown" &&
        item.name === activity?.activeTool
      )
        toolIndex = index;
    }
    const active = items[toolIndex];
    // The owner emits a turn's tool results per batch, in call order, so a
    // later call's result means every earlier call is over, whatever the live
    // activity still names; its own result never arrived, so it stays "result
    // unavailable" instead of "running". If results ever stream per call, a
    // slower earlier call would be hidden here: revisit this guard then.
    const passed = items
      .slice(toolIndex + 1)
      .some((item) => item.kind === "tool" && item.result !== undefined);
    if (active?.kind === "tool" && !passed) {
      items[toolIndex] = { ...active, status: "running" };
      awaitsCommand = true;
    }
  }
  // Later calls must not grow a tool group across a committed event.
  const breakBefore = new Set<string>();
  let previousSequence = 0;
  for (const item of items) {
    const sequence = itemSequences.get(item.id);
    if (sequence === undefined) continue;
    if (
      positions.some(
        (position) => previousSequence <= position && position < sequence,
      )
    )
      breakBefore.add(item.id);
    previousSequence = sequence;
  }
  const grouped = groupToolCalls(items, breakBefore);
  const commandAnchors = new Map<string, string>();
  for (const row of grouped) {
    if (row.kind === "assistant_message" && !assistantMessageVisible(row))
      continue;
    const members = row.kind === "tool_group" ? row.tools : [row];
    for (const member of members)
      for (const command of itemCommands.get(member.id) ?? [])
        commandAnchors.set(command, row.id);
  }
  const positionAnchors = new Map<number, string | null>();
  for (const position of positions) {
    let anchor: string | null = null;
    for (const row of grouped) {
      if (!shown(row)) continue;
      if (row.kind === "assistant_message" && !assistantMessageVisible(row))
        continue;
      const members = row.kind === "tool_group" ? row.tools : [row];
      if (
        members.some((member) => {
          const sequence = itemSequences.get(member.id);
          return sequence !== undefined && sequence <= position;
        })
      )
        anchor = row.id;
    }
    positionAnchors.set(position, anchor);
  }
  const collapsed = collapseProviderErrors(grouped, breakBefore);
  for (const [command, anchor] of commandAnchors)
    commandAnchors.set(command, collapsed.aliases.get(anchor) ?? anchor);
  for (const [position, anchor] of positionAnchors)
    if (anchor !== null)
      positionAnchors.set(position, collapsed.aliases.get(anchor) ?? anchor);
  const base = {
    commandAnchors,
    positionAnchors,
    completedMessageIds: completedMessageIds(messages),
    awaitsCommand,
    items: collapsed.items,
    commandIds,
    requestIds: new Set(
      messages.flatMap((message) =>
        message.requestId === undefined ? [] : [message.requestId],
      ),
    ),
  };
  return model === undefined
    ? base
    : { ...base, model, modelSequence, usage: { cost, tokens } };
}

/**
 * While a run works, a person can have it read a message that still waits.
 * An Agent's or an extension's message keeps its own turn.
 */
function offerSendNow(
  waiting: UserMessageItem[],
  sentNow: ReadonlySet<string>,
  runCommandId: string,
): void {
  // The run's own message is being read already.
  const offered = (item: UserMessageItem) =>
    sendable(item) && item.commandId !== runCommandId;
  const newest = waiting.map(offered).lastIndexOf(true);
  for (const [index, item] of waiting.entries())
    if (offered(item))
      waiting[index] = {
        ...item,
        sendNow:
          item.commandId !== undefined && sentNow.has(item.commandId)
            ? "sent"
            : index === newest
              ? "newest"
              : "offered",
      };
}

/**
 * How a waiting message is named, in the same words on every surface. "Queued"
 * covers a running command too: it sits on one line beside the send-now keys.
 */
export function waitingMessageStatus(
  item: Readonly<{
    offline?: boolean | undefined;
    sendNow?: UserMessageItem["sendNow"] | undefined;
    readAfterCommand?: boolean | undefined;
  }>,
): string {
  if (item.offline === true) return "Reconnecting… sends when back";
  if (item.sendNow === "sent") return "Sending now…";
  if (item.sendNow !== undefined || item.readAfterCommand === true)
    return "Queued";
  return "Waiting to send";
}

/**
 * Mark the messages, in the order they are shown, that wait for something
 * else. The first one sent to a free Agent is only on its way.
 */
function markWaiting(
  items: readonly UserMessageItem[],
  runCommandId: string | undefined,
  agentOccupied: boolean,
): readonly UserMessageItem[] {
  return items.map((item, index) => {
    const offline = item.status === "queued" && item.commandId === undefined;
    const ownRun =
      runCommandId !== undefined && item.commandId === runCommandId;
    const behind = runCommandId !== undefined || agentOccupied || index > 0;
    if (offline || (behind && !ownRun)) return { ...item, waits: true };
    return item.status === "queued" && !ownRun
      ? { ...item, waits: "late" }
      : item;
  });
}

function sendable(item: UserMessageItem): boolean {
  return item.origin === undefined && item.author?.kind !== "agent";
}

/** Project replaceable live work without copying settled history. */
export function buildTimelineTail(
  durable: DurableTimelineProjection,
  progress: SessionProgress | null,
  queued: readonly SessionPendingPrompt[],
  admissions: readonly LocalPromptAdmission[] = [],
  authorOf: ParakeetAuthorOf = noAuthor,
  /** The command the owner is running now, when it is: live progress is its output. */
  runCommandId?: string,
  /** Messages this client already sent now. */
  sentNow: ReadonlySet<string> = new Set(),
  /** The Agent is busy with other work than this Session's. */
  agentOccupied = false,
): readonly TimelineItem[] {
  const visibleProgress =
    progress === null ||
    durable.completedMessageIds.has(progress.messageId) ||
    (progress.text === "" && progress.thinking === "")
      ? undefined
      : progress;
  if (
    admissions.length === 0 &&
    visibleProgress === undefined &&
    queued.length === 0
  )
    return [];

  const items: UserMessageItem[] = [];
  const queuedCommandIds = new Set(queued.map(({ commandId }) => commandId));
  for (const prompt of queued) {
    if (durable.commandIds.has(prompt.commandId)) continue;
    const queuedItem: UserMessageItem = {
      id: prompt.commandId,
      kind: "user_message",
      commandId: prompt.commandId,
      status: "queued",
      text: messageNotice(prompt.meta) ?? prompt.text,
      pictures: prompt.images?.length ?? 0,
      origin: prompt.origin,
      author: authorOf(prompt.meta),
      media: messageMedia(prompt.meta),
    };
    // A delivery of a later host is not named; the message still waits.
    const waiting: UserMessageItem =
      prompt.delivery === "unknown"
        ? queuedItem
        : prompt.delivery === "steer" && durable.awaitsCommand
          ? { ...queuedItem, delivery: "steer", readAfterCommand: true }
          : { ...queuedItem, delivery: prompt.delivery };
    items.push(withRequestId(waiting, prompt.requestId));
  }
  if (runCommandId !== undefined) offerSendNow(items, sentNow, runCommandId);
  for (const admission of admissions) {
    if (
      durable.requestIds.has(admission.requestId) ||
      queued.some((prompt) => prompt.requestId === admission.requestId)
    )
      continue;
    if (
      admission.commandId !== undefined &&
      (queuedCommandIds.has(admission.commandId) ||
        durable.commandIds.has(admission.commandId))
    )
      continue;
    const baseItem = {
      id: admission.requestId,
      kind: "user_message",
      requestId: admission.requestId,
      status:
        admission.status === "failed"
          ? "failed"
          : admission.status === "accepted"
            ? "accepted"
            : admission.status === "queued-local"
              ? "queued"
              : "pending",
      delivery: admission.delivery,
      text: admission.content,
      pictures: admission.images?.length ?? 0,
    } satisfies Omit<UserMessageItem, "commandId" | "error">;
    const commandItem =
      admission.commandId === undefined
        ? baseItem
        : { ...baseItem, commandId: admission.commandId };
    const item: UserMessageItem =
      admission.error === undefined
        ? commandItem
        : { ...commandItem, error: admission.error };
    items.push(item);
  }
  // Group only unresolved input; settled history and live progress keep their
  // places. Filtering preserves the owner's order within each delivery group.
  return [
    ...(visibleProgress === undefined
      ? []
      : [progressItem(visibleProgress, runCommandId)]),
    ...markWaiting(
      [
        ...items.filter(
          (item) => item.status !== "failed" && item.delivery === "steer",
        ),
        ...items.filter(
          (item) => item.status !== "failed" && item.delivery !== "steer",
        ),
      ],
      runCommandId,
      agentOccupied,
    ),
    ...items.filter((item) => item.status === "failed"),
  ];
}

/** Overlay live progress and an optimistic prompt over stable durable rows. */
export function buildTimeline(
  durable: DurableTimelineProjection,
  progress: SessionProgress | null,
  queued: readonly SessionPendingPrompt[],
  admissions: readonly LocalPromptAdmission[] = [],
): TimelineProjection {
  const tail = buildTimelineTail(durable, progress, queued, admissions);
  if (tail.length === 0) return durable;
  const items = [...durable.items, ...tail];
  if (durable.model === undefined || durable.usage === undefined)
    return { items };
  return {
    items,
    model: durable.model,
    modelSequence: durable.modelSequence,
    usage: durable.usage,
  };
}
