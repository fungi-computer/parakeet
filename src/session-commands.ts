import { WhistleActionError } from "@fungi.computer/whistle";
import type {
  SessionContext,
  SessionMessage,
} from "@fungi.computer/session-wire";
import { formatTokenCount } from "./core/format-context.js";
import { formatTokens } from "./core/format-tokens.js";
import { formatMoney } from "@fungi.computer/caps/lib/format-money";
import { nanoid } from "@fungi.computer/cairn";
import { ShiitakeError } from "@fungi.computer/session-wire";
import type { ParakeetSessionCommand } from "./session.js";
import type {
  WhistleContribution,
  WhistleExecutionInput,
  WhistleInteraction,
  WhistleRuntime,
} from "@fungi.computer/whistle";
import { z } from "zod";
import type { AccountAllowance } from "./account-commands.js";
import { buildDurableTimeline } from "./core/build-timeline.js";

import { formatUpcoming, formatWhen, oneLine } from "./core/picker-text.js";
import {
  sessionActivityStatus,
  sessionViewState,
  type SessionViewFacts,
} from "./core/session-view-state.js";
import type { UserMessageItem } from "./store/types.js";

/** A choice prompt holds at most 256 options; the default read already bounds this. */
const maxForkOptions = 200;

const queueArguments = z.strictObject({ action: z.literal("list") });
const queueArgumentsSchema = z
  .record(z.string(), z.json())
  .parse(structuredClone(z.toJSONSchema(queueArguments)));

export type SessionCommandRuntime = Pick<WhistleRuntime, "contribute">;
export type SessionCommandSession = Readonly<{
  read: (input?: { before?: string }) => Promise<
    Readonly<{
      sessionId: string;
      hasMore?: boolean;
      oldestCursor?: string | null;
      context?: SessionContext;
      messages?: Parameters<typeof buildDurableTimeline>[0];
      compactions?: Parameters<typeof buildDurableTimeline>[1];
      pending: Readonly<{
        hasMore?: boolean;
        prompts: readonly Readonly<{
          commandId: string;
          text: string;
          delivery: "steer" | "followUp" | "unknown";
        }>[];
      }>;
    }> &
      SessionViewFacts
  >;
  /** Execute a type-discriminated Session command, including `fork`. */
  command: ParakeetSessionCommand;
}>;

/** An account that pays for a provider's answers. */
export type ChatAccount = Readonly<{
  /** Provider id on the messages it answered. */
  providerId: string;
  /** Name shown to the person. */
  name: string;
  /** A subscription's turns have no price; keys and Fungi credit are charged. */
  pays: "subscription" | "key" | "credit";
  /** Where the provider shows how much of a subscription is left. */
  usagePage?: string | undefined;
  /** What a subscription's last answer said about its limits. */
  allowance?: AccountAllowance | undefined;
}>;

/** Shared Session actions with optional human presentation callbacks. */
export type ParakeetSessionCommandOptions = Readonly<{
  /** Host source that owns the contribution lease. */
  sourceId: string;
  /** Namespace for the Session commands. */
  namespace: string;
  /** Open the host's saved-Session chooser. */
  sessionResume?: (() => void | Promise<void>) | undefined;
  /** Whether this host currently supports saved-Session selection. */
  sessionResumeAvailable: boolean;
  /** Navigate to the Session a fork just created. */
  onForked?: ((sessionId: string) => void | Promise<void>) | undefined;
  /** Whether this host currently supports navigating to a forked Session. */
  forkAvailable: boolean;
  /** Show a title the owner just saved; null means the derived title is back. */
  onTitled?: ((title: string | null) => void | Promise<void>) | undefined;
  /** This person's model accounts; `/usage` names the ones a chat used. */
  accounts?:
    ((signal: AbortSignal) => Promise<readonly ChatAccount[]>) | undefined;
  /** One sentence on the Fungi credit left, or none when signed out of Fungi. */
  credit?: ((signal: AbortSignal) => Promise<string | undefined>) | undefined;
  /** Show the usage lines the host's own way, such as beside a Billing button. */
  showUsage?: ((lines: readonly string[]) => void) | undefined;
}>;

/** The owner's bound for one user-set Session title, in code points. */
const maxTitleLength = 120;

const nameArguments = z
  .strictObject({ title: z.string() })
  .optional()
  .transform((value) => value?.title.trim().replaceAll(/\s+/gu, " ") ?? "");

/** The owner's bound for one compaction focus, in UTF-16 units. */
const maxCompactionInstructions = 4_096;

const compactArguments = z
  .strictObject({ instructions: z.string() })
  .optional()
  .transform((value) => value?.instructions.trim() ?? "");

/** Tell the human, when one is present, and return the same text. */
function tell(interaction: WhistleInteraction | undefined, message: string) {
  interaction?.notify({ type: "info", message });
  return message;
}

/** A limit by its length, such as "5-hour" or "weekly". */
function limitName(minutes: number): string {
  if (minutes === 7 * 24 * 60) return "weekly";
  if (minutes % (24 * 60) === 0) return `${String(minutes / (24 * 60))}-day`;
  if (minutes % 60 === 0) return `${String(minutes / 60)}-hour`;
  return `${String(minutes)}-minute`;
}

/** What is known of one subscription, or where its owner can look. */
function subscriptionLine(account: ChatAccount, now: number): string {
  // A limit that has started again since that answer says nothing about now.
  const windows = (account.allowance?.windows ?? []).filter(
    ({ resetAt }) => resetAt === undefined || resetAt > now,
  );
  if (account.allowance === undefined || windows.length === 0)
    return `Fungi has not been told how much of your ${account.name} subscription is left${account.usagePage === undefined ? "" : `; check ${account.usagePage}`}.`;
  const used = windows.map(
    ({ minutes, usedPercent, resetAt }) =>
      `${String(Math.round(usedPercent))}% of the ${limitName(minutes)} limit used${resetAt === undefined ? "" : `, resets ${formatUpcoming(resetAt, now)}`}`,
  );
  return `${account.name}: ${used.join("; ")} (as of ${formatWhen(account.allowance.asOf, now)}).`;
}

/** The credit line, or why it is missing; the rest of the answer still shows. */
async function creditLine(
  read: ParakeetSessionCommandOptions["credit"],
  signal: AbortSignal,
): Promise<readonly string[]> {
  try {
    const line = await read?.(signal);
    return line === undefined ? [] : [line];
  } catch (cause) {
    signal.throwIfAborted();
    return [
      `Fungi credit could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
    ];
  }
}

const paidWith = (account: ChatAccount): string =>
  account.pays === "credit" ? "Fungi credit" : `your ${account.name} API key`;

/** Tokens, who paid for them, then what is left of each subscription. */
function usageSummary(
  tokens: number,
  cost: number,
  used: readonly ChatAccount[],
  accounts: readonly ChatAccount[],
  now: number,
): readonly string[] {
  const covered = used.filter(({ pays }) => pays === "subscription");
  const charged = used.filter(({ pays }) => pays !== "subscription");
  const paid =
    charged.length === 0
      ? ""
      : `, paid with ${charged.map(paidWith).join(" and ")}`;
  const names = covered.map(({ name }) => name).join(" and ");
  return [
    covered.length === 0
      ? `Usage: ${formatTokens(tokens)} · ${formatMoney(cost)} this chat${paid}.`
      : cost === 0
        ? `Usage: ${formatTokens(tokens)} this chat, covered by your ${names} subscription.`
        : `Usage: ${formatTokens(tokens)} this chat, partly covered by your ${names} subscription. The rest: ${formatMoney(cost)}${paid}.`,
    ...accounts
      .filter(
        (account) =>
          covered.includes(account) ||
          (account.pays === "subscription" && account.allowance !== undefined),
      )
      .map((account) => subscriptionLine(account, now)),
  ];
}

/** Shared Session definitions; a pane includes its model command in this namespace. */
export function sessionCommandDefinitions(
  session: SessionCommandSession,
  options: ParakeetSessionCommandOptions,
): WhistleContribution["commands"] {
  const unavailable = (name: string): never => {
    throw new Error(`${name} is unavailable in this host.`);
  };
  const contribution = {
    sourceId: options.sourceId,
    namespace: options.namespace,
    commands: [
      {
        id: "session",
        title: "Session status",
        category: "Advanced",
        projections: {
          help: { order: 1 },
          palette: { order: 1 },
          slash: { aliases: ["session"], order: 1 },
        },
        handler: async ({ interaction }: WhistleExecutionInput) => {
          const snapshot = await session.read();
          return tell(
            interaction,
            `Session ${snapshot.sessionId} is ${sessionActivityStatus(sessionViewState(snapshot))}; ${String(snapshot.pending.prompts.length)} queued prompt${snapshot.pending.prompts.length === 1 ? "" : "s"}.`,
          );
        },
      },
      {
        id: "context",
        title: "Context usage",
        category: "Conversation",
        projections: {
          help: { order: 2 },
          palette: { order: 2 },
          slash: { aliases: ["context"], order: 2 },
        },
        handler: async ({ interaction }: WhistleExecutionInput) => {
          const { context } = await session.read();
          return tell(
            interaction,
            context === undefined
              ? "Context size is not counted for this conversation. /compact still works to make room."
              : `Context: ${formatTokenCount(context.tokens)}${context.window === null ? " tokens; model window unknown" : ` of ${formatTokenCount(context.window)} tokens`}. Use /compact to make room.`,
          );
        },
      },
      {
        id: "usage",
        title: "Chat usage",
        category: "Conversation",
        projections: {
          help: { order: 2 },
          palette: { order: 2 },
          slash: { aliases: ["usage"], order: 2 },
        },
        handler: async ({ interaction }: WhistleExecutionInput) => {
          let snapshot = await session.read();
          let tokens = 0;
          let cost = 0;
          const signal = interaction?.signal ?? new AbortController().signal;
          const accounts = (await options.accounts?.(signal)) ?? [];
          const used = new Set<ChatAccount>();
          const payer = ({ value }: SessionMessage) =>
            value.role === "assistant"
              ? accounts.find((one) => one.providerId === value.provider)
              : undefined;
          const cursors = new Set<string>();
          for (let page = 0; page < 100; page += 1) {
            interaction?.signal.throwIfAborted();
            const messages = snapshot.messages ?? [];
            tokens += buildDurableTimeline(messages).usage?.tokens ?? 0;
            const priced = messages.filter((message) => {
              const account = payer(message);
              if (account !== undefined) used.add(account);
              return account?.pays !== "subscription";
            });
            cost += buildDurableTimeline(priced).usage?.cost ?? 0;
            if (snapshot.hasMore !== true) {
              const lines = usageSummary(
                tokens,
                cost,
                [...used],
                accounts,
                Date.now(),
              );
              const credit = await creditLine(options.credit, signal);
              const all = [...lines, ...credit];
              if (options.showUsage === undefined)
                return tell(interaction, all.join("\n"));
              options.showUsage(all);
              return all.join("\n");
            }
            const before = snapshot.oldestCursor;
            if (before === undefined || before === null || cursors.has(before))
              throw new WhistleActionError(
                "history_incomplete",
                "Older chat usage could not be read. Try /usage again after reconnecting.",
              );
            cursors.add(before);
            snapshot = await session.read({ before });
          }
          throw new WhistleActionError(
            "usage_limit",
            "This chat exceeds the 100-page usage summary limit.",
          );
        },
      },
      {
        id: "queue",
        title: "Queued prompts",
        category: "Advanced",
        projections: {
          help: { order: 3 },
          palette: { order: 3 },
          slash: {
            aliases: ["queue"],
            order: 3,
            arguments: {
              hint: "list",
              words: [
                {
                  word: "list",
                  description: "List accepted queued prompts",
                  arguments: { action: "list" },
                },
              ],
            },
          },
        },
        action: { inputSchema: queueArgumentsSchema },
        handler: async ({
          arguments: rawArguments,
          interaction,
        }: WhistleExecutionInput) => {
          const args = queueArguments.safeParse(
            rawArguments ?? { action: "list" },
          );
          if (!args.success) throw new Error("/queue requires list.");
          const snapshot = await session.read();
          const prompts = snapshot.pending.prompts;
          const settled = snapshot.terminals.map(
            (terminal) => `${terminal.outcome} · ${terminal.commandId}`,
          );
          tell(
            interaction,
            prompts.length === 0 && settled.length === 0
              ? "No queued prompts."
              : [
                  ...prompts.map(
                    (prompt, index) =>
                      `${String(index + 1)}. queued · accepted: ${prompt.text}`,
                  ),
                  ...settled,
                  ...(snapshot.pending.hasMore === true
                    ? ["More accepted prompts are waiting outside this view."]
                    : []),
                ].join("\n"),
          );
        },
      },
      {
        id: "resume",
        title: "Resume a conversation",
        category: "Conversation",
        projections: {
          help: { order: 5 },
          palette: { order: 5 },
          slash: { aliases: ["resume"], order: 5 },
        },
        handler: async () => {
          if (
            !options.sessionResumeAvailable ||
            options.sessionResume === undefined
          ) {
            unavailable("/resume");
            return;
          }
          await options.sessionResume();
        },
      },
      {
        id: "fork",
        title: "Fork conversation",
        category: "Conversation",
        projections: {
          help: { order: 7 },
          palette: { order: 7 },
          slash: { aliases: ["fork"], order: 7 },
        },
        handler: async ({ interaction }: WhistleExecutionInput) => {
          const onForked = options.onForked;
          if (!options.forkAvailable || onForked === undefined) {
            unavailable("/fork");
            return;
          }
          const snapshot = await session.read();
          if (sessionActivityStatus(sessionViewState(snapshot)) !== "idle")
            throw new Error("Wait for the current run to finish, then fork.");
          // The timeline builder carries the tool-call view (script parser,
          // diff engine); only a fork needs it, so a window that merely lists
          // commands does not load it.
          const { buildDurableTimeline } =
            await import("./core/build-timeline.js");
          const candidates = buildDurableTimeline(
            snapshot.messages ?? [],
            snapshot.compactions ?? [],
          ).items.filter(
            (item): item is UserMessageItem => item.kind === "user_message",
          );
          if (candidates.length === 0)
            throw new Error("No messages to fork from.");
          if (interaction === undefined)
            throw new Error("Forking a Session needs a person.");
          const ordered = [...candidates].reverse().slice(0, maxForkOptions);
          const now = Date.now();
          const answer = await interaction.prompt({
            type: "choice",
            message: "Fork from which message?",
            summary: "Start a new conversation from your message.",
            options: ordered.map((item) => ({
              value: item.id,
              label: oneLine(item.text, 44) || "(empty message)",
              description:
                item.at === undefined ? undefined : formatWhen(item.at, now),
            })),
          });
          const forked = await interaction.run(async () => {
            try {
              return await session.command({ type: "fork", entryId: answer });
            } catch (error) {
              if (error instanceof ShiitakeError) {
                if (error.boundary === "runtime" && error.cause === "conflict")
                  throw new Error(
                    "Wait for the current run to finish, then fork.",
                    { cause: error },
                  );
                if (error.boundary === "store" && error.cause === "unavailable")
                  throw new Error(
                    "That message is no longer available to fork from.",
                    { cause: error },
                  );
                if (error.boundary === "runtime" && error.cause === "rejected")
                  throw new Error(
                    "A conversation with people outside your Team can't be copied.",
                    { cause: error },
                  );
              }
              throw error;
            }
          });
          await interaction.run(async () => {
            await onForked(forked.sessionId);
          });
        },
      },
      {
        id: "compact",
        title: "Compact conversation",
        category: "Conversation",
        description:
          "Summarize older context now; optional text sets its focus",
        projections: {
          help: { order: 8 },
          palette: { order: 8 },
          slash: {
            aliases: ["compact"],
            order: 8,
            arguments: {
              hint: "[instructions]",
              text: { field: "instructions", arguments: {} },
            },
          },
        },
        handler: async ({ arguments: input }: WhistleExecutionInput) => {
          const parsed = compactArguments.safeParse(input);
          if (!parsed.success)
            throw new Error("Use /compact, or /compact <what to focus on>.");
          const instructions = parsed.data;
          if (instructions.length > maxCompactionInstructions)
            throw new Error(
              `Compaction instructions are at most ${String(maxCompactionInstructions)} characters.`,
            );
          // One request id per invocation; the owner replays a retried one.
          await session.command(
            instructions.length === 0
              ? { type: "compact", requestId: nanoid() }
              : { type: "compact", requestId: nanoid(), instructions },
          );
          return "Compaction queued; it runs after any current work.";
        },
      },
      {
        id: "name",
        title: "Name conversation",
        category: "Conversation",
        description: "Set the conversation title; no text restores it",
        projections: {
          help: { order: 9 },
          palette: { order: 9 },
          slash: {
            aliases: ["name"],
            order: 9,
            arguments: {
              hint: "[title]",
              text: { field: "title", arguments: {} },
            },
          },
        },
        handler: async ({ arguments: input }: WhistleExecutionInput) => {
          const parsed = nameArguments.safeParse(input);
          if (!parsed.success)
            throw new Error("Use /name <title>, or /name to clear it.");
          const text = parsed.data;
          if (Array.from(text).length > maxTitleLength)
            throw new Error(
              `A conversation title is at most ${String(maxTitleLength)} characters.`,
            );
          const title = text.length === 0 ? null : text;
          await session.command({ type: "title", title });
          await options.onTitled?.(title);
          return title === null
            ? "Conversation title cleared; it follows the first prompt again."
            : `Conversation named "${title}".`;
        },
      },
    ],
  } satisfies Parameters<SessionCommandRuntime["contribute"]>[0];
  return contribution.commands;
}

/** Contribute the shared Session command vocabulary to one Whistle host. */
export function contributeSessionCommands(
  commands: Pick<SessionCommandRuntime, "contribute">,
  session: SessionCommandSession,
  options: ParakeetSessionCommandOptions,
) {
  return commands.contribute({
    sourceId: options.sourceId,
    namespace: options.namespace,
    commands: sessionCommandDefinitions(session, options),
  });
}
