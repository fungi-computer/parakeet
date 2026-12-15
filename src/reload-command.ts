import { z } from "zod";
import { WhistleActionError } from "@fungi.computer/whistle";
import type {
  WhistleContribution,
  WhistleExecutionInput,
  WhistleRuntime,
} from "@fungi.computer/whistle";

/**
 * One category a host can account for in `/reload`, described by the owner
 * that already holds it. Nothing here caches, restarts or replaces anything:
 * `now` re-reads through the owner's own refresh, `next_turn` names a source
 * the owner already re-reads at the start of every turn, and `unsupported`
 * names a category with no safe re-read or replace lifecycle today.
 */
export type ReloadSource = Readonly<
  {
    /** The category the report names, such as "model catalog". */
    name: string;
  } & (
    | {
        /** Re-read now, while the command runs. */
        effect: "now";
        /** Re-read this category; a rejection is reported, never thrown. */
        reload: (signal: AbortSignal) => Promise<void>;
      }
    | {
        /** The owner already re-reads it at the start of every turn. */
        effect: "next_turn";
      }
    | {
        /** No safe re-read or replace lifecycle exists for it today. */
        effect: "unsupported";
        /** Why it cannot be reloaded, shown in the report. */
        reason: string;
      }
  )
>;

/** Where one `/reload` contribution comes from and what it can report. */
export type ReloadCommandOptions = Readonly<{
  /** Host source that owns the contribution lease. */
  sourceId: string;
  /** Namespace for the reload command. */
  namespace: string;
  /** Read at execution so the report names the categories mounted right now. */
  sources: () => readonly ReloadSource[];
}>;

function failure(cause: unknown): string {
  return cause instanceof Error && cause.message.length > 0
    ? cause.message.slice(0, 200)
    : "refresh failed";
}

/** Refresh each source once; presentation never infers success from prose. */
async function refreshSources(
  sources: readonly ReloadSource[],
  signal: AbortSignal,
) {
  const refreshed: string[] = [];
  const failed: string[] = [];
  const nextTurn: string[] = [];
  const unsupported: string[] = [];
  const reloadable: Extract<ReloadSource, { effect: "now" }>[] = [];
  for (const source of sources) {
    if (source.effect === "next_turn") nextTurn.push(source.name);
    else if (source.effect === "unsupported")
      unsupported.push(`${source.name} (${source.reason})`);
    else reloadable.push(source);
  }
  // Each refresh settles on its own: one failure is reported, never thrown,
  // and never stops the others. A synchronous throw settles as a rejection.
  const settled = await Promise.allSettled(
    reloadable.map((source) =>
      Promise.resolve().then(() => source.reload(signal)),
    ),
  );
  reloadable.forEach((source, index) => {
    const result = settled[index];
    if (result?.status === "fulfilled") refreshed.push(source.name);
    else failed.push(`${source.name} (${failure(result?.reason)})`);
  });
  return { refreshed, failed, nextTurn, unsupported };
}

function formatReport(
  report: Awaited<ReturnType<typeof refreshSources>>,
  details: boolean,
): string {
  const order = (names: readonly string[]) =>
    [...names].sort((left, right) => left.localeCompare(right)).join(", ");
  const { refreshed, failed, nextTurn, unsupported } = report;
  const lines = [
    refreshed.length === 0
      ? "Nothing could be reloaded."
      : `Reloaded: ${order(refreshed)}.`,
  ];
  if (failed.length > 0) lines.push(`Failed: ${order(failed)}.`);
  if (details) {
    if (nextTurn.length > 0)
      lines.push(`Re-read at the next turn: ${order(nextTurn)}.`);
    if (unsupported.length > 0)
      lines.push(`Not reloadable: ${order(unsupported)}.`);
    lines.push("Active work and its captured context were not changed.");
  }
  return lines.join("\n");
}

/** Refresh what supports it and report every category honestly. */
export async function reloadSources(
  sources: readonly ReloadSource[],
  signal: AbortSignal,
): Promise<string> {
  return formatReport(await refreshSources(sources, signal), true);
}

/** The shared `/reload` definition over host-described reload sources. */
export function reloadCommandDefinitions(
  options: Pick<ReloadCommandOptions, "sources">,
): WhistleContribution["commands"] {
  return [
    {
      id: "reload",
      title: "Reload",
      category: "Settings",
      description: "Re-read settings that support it",
      projections: {
        help: {},
        palette: {},
        slash: {
          aliases: ["reload"],
          arguments: {
            hint: "details",
            words: [{ word: "details", arguments: { details: true } }],
          },
        },
      },
      handler: async ({
        interaction,
        arguments: args,
      }: WhistleExecutionInput) => {
        const result = await refreshSources(
          options.sources(),
          interaction?.signal ?? new AbortController().signal,
        );
        const details = z
          .object({ details: z.literal(true) })
          .safeParse(args).success;
        const message = formatReport(result, details);
        if (result.failed.length > 0)
          throw new WhistleActionError("reload_failed", message);
        interaction?.notify({ type: "info", message });
        return formatReport(result, true);
      },
    },
  ];
}

/** Contribute `/reload` to one Whistle host. */
export function contributeReloadCommand(
  commands: Pick<WhistleRuntime, "contribute">,
  options: ReloadCommandOptions,
) {
  return commands.contribute({
    sourceId: options.sourceId,
    namespace: options.namespace,
    commands: reloadCommandDefinitions(options),
  });
}
