import type {
  AssistantMessageItem,
  ProjectedItem,
  TimelineItem,
  ToolGroupItem,
  ToolItem,
} from "../store/types.js";
import { assistantMessageVisible } from "./assistant-visibility.js";
import {
  liveOutputLines,
  toolCallView,
  type ToolCallView,
  type ToolKind,
} from "./tool-view.js";
import type { SessionToolOutput } from "@fungi.computer/session-wire";

/** Overlay only running calls; settled rows and their lazy result views stay shared. */
export function overlayToolOutput(
  items: readonly TimelineItem[],
  output: readonly SessionToolOutput[],
): readonly TimelineItem[] {
  if (output.length === 0) return items;
  return items.map((item) => {
    if (item.kind !== "tool_group") return item;
    const tools = item.tools.map((tool) => {
      const slot = output.find((candidate) => candidate.toolCallId === tool.id);
      if (tool.status !== "running" || slot === undefined) return tool;
      return {
        ...tool,
        live: {
          lines: liveOutputLines(slot.tail),
          droppedBytes: slot.droppedBytes,
          revision: slot.revision,
        },
      };
    });
    if (tools.every((tool, index) => tool === item.tools[index])) return item;
    const calls = item.calls.map((call, index) => {
      const tool = tools[index];
      return tool === undefined || tool === item.tools[index]
        ? call
        : toolCallView(tool);
    });
    return {
      ...item,
      tools,
      calls,
      active: calls.find((call) => call.id === item.active?.id),
    };
  });
}

const nouns = {
  code: ["ran", "script", "scripts"],
  command: ["ran", "command", "commands"],
  edit: ["edited", "file", "files"],
  other: ["called", "tool", "tools"],
  read: ["read", "file", "files"],
  search: ["searched", "pattern", "patterns"],
} as const satisfies Record<ToolKind, readonly [string, string, string]>;

const failedNouns = {
  code: ["script", "scripts"],
  command: ["command", "commands"],
  edit: ["edit", "edits"],
  other: ["tool call", "tool calls"],
  read: ["read", "reads"],
  search: ["search", "searches"],
} as const satisfies Record<ToolKind, readonly [string, string]>;

/**
 * One-line summary from typed kinds, in first-seen order:
 * `Read 3 files, ran 2 commands, edited 1 file`. Files count distinct paths.
 */
export function summarizeToolCalls(
  calls: readonly ToolCallView[],
  /** A failure the Agent is retrying or went past: counted as retried, not failed. */
  isRetried: (call: ToolCallView) => boolean = () => false,
): string {
  const counts = new Map<ToolKind, { calls: number; paths: Set<string> }>();
  const failures = new Map<ToolKind, number>();
  let retried = 0;
  for (const call of calls) {
    if (call.status === "error" && isRetried(call)) {
      retried += 1;
      continue;
    }
    // A failed call is named as a failure, never counted among what got done.
    if (call.status === "error") {
      failures.set(call.kind, (failures.get(call.kind) ?? 0) + 1);
      continue;
    }
    const entry = counts.get(call.kind) ?? { calls: 0, paths: new Set() };
    entry.calls += 1;
    for (const path of call.paths) entry.paths.add(path);
    counts.set(call.kind, entry);
  }
  // Map iteration keeps first-seen order.
  const phrases = [...counts].map(([kind, entry]) => {
    const [verb, singular, plural] = nouns[kind];
    const countsFiles = kind === "read" || kind === "edit";
    const count =
      countsFiles && entry.paths.size > 0 ? entry.paths.size : entry.calls;
    return `${verb} ${String(count)} ${count === 1 ? singular : plural}`;
  });
  for (const [kind, count] of failures)
    phrases.push(
      `${String(count)} ${count === 1 ? failedNouns[kind][0] : failedNouns[kind][1]} failed`,
    );
  if (retried > 0) phrases.push(`${String(retried)} retried`);
  const text = phrases.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function groupStatus(calls: readonly ToolCallView[]): ToolGroupItem["status"] {
  if (calls.some((call) => call.status === "running")) return "running";
  if (calls.some((call) => call.status === "error" && call.recovered !== true))
    return "error";
  if (calls.some((call) => call.status === "unknown")) return "unknown";
  return "completed";
}

function groupDuration(tools: readonly ToolItem[]): number | undefined {
  let start: number | undefined;
  let end: number | undefined;
  for (const tool of tools) {
    if (tool.startedAt !== undefined)
      start = Math.min(start ?? tool.startedAt, tool.startedAt);
    if (tool.result !== undefined)
      end = Math.max(end ?? tool.result.timestamp, tool.result.timestamp);
  }
  return start === undefined || end === undefined
    ? undefined
    : Math.max(0, end - start);
}

/**
 * A failure is recovered when the Agent got past it: the next call of the same
 * kind that did not itself fail (chained through further failures) completed
 * and retried the same target: the same command or script, or a shared path. Other kinds never
 * recover it, so a read of a file does not undo a failed edit of that file.
 */
function recoveredBy(calls: readonly ToolCallView[], index: number): boolean {
  const call = calls[index];
  if (call?.status !== "error") return false;
  const next = calls
    .slice(index + 1)
    .find((other) => other.kind === call.kind && other.status !== "error");
  if (next?.status !== "completed") return false;
  return (
    next.recoveryKey === call.recoveryKey ||
    next.paths.some((path) => call.paths.includes(path))
  );
}

/** Build one group from a non-empty run of consecutive calls. */
export function toolGroup(
  tools: readonly [ToolItem, ...ToolItem[]],
): ToolGroupItem {
  const first = tools.map((tool) => toolCallView(tool));
  const calls = tools.map((tool, index) => {
    const call = first[index];
    if (call !== undefined && recoveredBy(first, index))
      return toolCallView(tool, true);
    // Any later call means the Agent moved on from this failure and is trying
    // again, whether that call has finished or is still running.
    const superseded = index < first.length - 1;
    return superseded && call?.status === "error"
      ? toolCallView(tool, false, true)
      : (call ?? toolCallView(tool));
  });
  const status = groupStatus(calls);
  const active = [...calls].reverse().find((call) => call.status === "running");
  return {
    active,
    calls,
    durationMs: status === "running" ? undefined : groupDuration(tools),
    failedCount: calls.filter(
      (call) => call.status === "error" && call.recovered !== true,
    ).length,
    id: `tools:${tools[0].id}`,
    kind: "tool_group",
    recoveredCount: calls.filter((call) => call.recovered === true).length,
    status,
    summary:
      calls.length === 1 && calls[0] !== undefined
        ? `${calls[0].verb} ${calls[0].label}`
        : summarizeToolCalls(calls),
    tools,
  };
}

/**
 * Fold a stretch of tool work into one group. User rows and rendered assistant
 * content end the stretch; invisible assistant rows can span it.
 */
export function groupToolCalls(
  items: readonly ProjectedItem[],
  breakBefore: ReadonlySet<string> = new Set(),
): TimelineItem[] {
  const rows: TimelineItem[] = [];
  let run: ToolItem[] = [];
  let nontextRows: AssistantMessageItem[] = [];
  const flush = () => {
    const [first, ...rest] = run;
    if (first !== undefined) rows.push(toolGroup([first, ...rest]));
    rows.push(...nontextRows);
    run = [];
    nontextRows = [];
  };
  for (const item of items) {
    if (breakBefore.has(item.id)) flush();
    if (item.kind === "tool") {
      run.push(item);
      continue;
    }
    if (
      item.kind === "assistant_message" &&
      !assistantMessageVisible(item) &&
      run.length > 0
    ) {
      nontextRows.push(item);
      continue;
    }
    flush();
    rows.push(item);
  }
  flush();
  return rows;
}

/** View-only open/closed state shared by the browser and terminal renderers. */
export type ToolDisclosureState = Readonly<{
  /**
   * `default` follows each row's default; `expanded` and `collapsed` are the
   * terminal's global details toggle and override defaults.
   */
  mode: "collapsed" | "default" | "expanded";
  /** Explicit reader choices by group or call id; they win over the mode. */
  overrides: ReadonlyMap<string, boolean>;
}>;

/** Defaults only, with no reader choices. */
export const initialToolDisclosure: ToolDisclosureState = Object.freeze({
  mode: "default",
  overrides: new Map<string, boolean>(),
});

/** Active and failed groups show every call; clean history retains a visible tail. */
export function toolGroupDefaultOpen(group: ToolGroupItem): boolean {
  return group.status !== "completed";
}

/** Even a folded group shows recent calls, rather than hiding all tool work. */
export function visibleToolCalls(
  group: ToolGroupItem,
  open: boolean,
): readonly ToolCallView[] {
  return open ? group.calls : group.calls.slice(-3);
}

/**
 * A failed call opens by default so its error is visible; a recovered one stays
 * compact. A renderer that wants the error-first view of a failure the run went
 * past (`superseded`) can fold it; the terminal keeps it open.
 */
export function toolCallDefaultOpen(call: ToolCallView): boolean {
  return call.status === "error" && call.recovered !== true;
}

/** Whether a group or call is currently open. */
export function disclosureOpen(
  state: ToolDisclosureState,
  id: string,
  defaultOpen: boolean,
): boolean {
  const override = state.overrides.get(id);
  if (override !== undefined) return override;
  if (state.mode === "default") return defaultOpen;
  return state.mode === "expanded";
}

/** Flip one group or call, recording the reader's explicit choice. */
export function toggleDisclosure(
  state: ToolDisclosureState,
  id: string,
  defaultOpen: boolean,
): ToolDisclosureState {
  const overrides = new Map(state.overrides);
  overrides.set(id, !disclosureOpen(state, id, defaultOpen));
  return { ...state, overrides };
}

/**
 * Expand everything, or collapse everything when the reader has expanded
 * anything. Either way individual choices are cleared.
 */
export function toggleAllDisclosure(
  state: ToolDisclosureState,
): ToolDisclosureState {
  const anyOpen =
    state.mode === "expanded" ||
    [...state.overrides.values()].some((open) => open);
  return {
    mode: anyOpen ? "collapsed" : "expanded",
    overrides: new Map(),
  };
}

/**
 * The failed calls to show as retried: a call the Agent went past with any
 * later call in the same turn, wherever that call sits (a later group, after
 * assistant text), and the last call of the live turn while that turn runs. A
 * turn ends at the next person's message, so an earlier turn's failure it ended
 * on is never retried, whatever the Session is doing now.
 */
export function retriedToolCalls(
  items: readonly TimelineItem[],
  live: Readonly<{
    /** The live turn is working. */
    running: boolean;
    /**
     * Newer history is not loaded, so the items end mid-conversation: the last
     * turn here is not the live one and may be cut, its true ending unknown.
     */
    windowCut: boolean;
  }>,
): ReadonlySet<string> {
  const retried = new Set<string>();
  let turn: ToolCallView[] = [];
  const close = (isLive: boolean) => {
    turn.forEach((call, index) => {
      if (call.status !== "error") return;
      // A last call whose turn may continue, beyond what is loaded or because
      // the Agent is still working, is no alarm.
      if (
        index < turn.length - 1 ||
        (isLive && (live.running || live.windowCut))
      )
        retried.add(call.id);
    });
    turn = [];
  };
  /** The run that produced the next Agent output after `index`, if any. */
  const nextRun = (index: number): string | undefined | null => {
    for (let at = index + 1; at < items.length; at += 1) {
      const item = items[at];
      if (item?.kind === "assistant_message") {
        // Live progress that names no run is output not yet attributed: skip it.
        if (item.pending && item.commandId === undefined) continue;
        return item.commandId;
      }
      if (item?.kind === "tool_group") return item.tools[0]?.commandId;
    }
    return null;
  };
  items.forEach((item, index) => {
    if (item.kind === "tool_group") {
      turn.push(...item.calls);
      return;
    }
    // Only a delivered message starts the next turn: a queued, pending,
    // accepted or failed send belongs to no turn yet. The turn follows the
    // Agent's run: a delivered message the Agent's next output does not answer
    // as its own run (a steer into work in progress) does not end it, and
    // neither does one with no output yet while the Agent is still working.
    if (
      item.kind !== "user_message" ||
      item.status !== "confirmed" ||
      item.outcome !== undefined ||
      item.author?.kind === "agent"
    )
      return;
    const run = nextRun(index);
    const startsRun =
      run === null
        ? !live.running
        : run === undefined ||
          item.commandId === undefined ||
          run === item.commandId;
    if (startsRun) close(false);
  });
  close(true);
  return retried;
}

/**
 * The timeline's retried failed calls, from what the conversation holds: the
 * live turn's working state and whether newer history is still unloaded.
 */
export function retriedCallsFor(
  timeline: Readonly<{
    settled: readonly TimelineItem[];
    tail: readonly TimelineItem[];
    hasNewerHistory: boolean;
  }>,
  running: boolean,
): ReadonlySet<string> {
  return retriedToolCalls([...timeline.settled, ...timeline.tail], {
    running,
    windowCut: timeline.hasNewerHistory,
  });
}
