import type {
  WhistleCommandKey,
  WhistleContribution,
  WhistleExecutionInput,
  WhistleRuntime,
} from "@fungi.computer/whistle";

import { keyBindings, slashRegistry } from "./slash.js";

/** The few commands every Parakeet client has, whatever the backend offers. */
export type ParakeetBuiltinOptions = Readonly<{
  /** Clear the composer draft and any notice. */
  clear: () => void;
  /** The current model selection, when the host can observe it. */
  hasModel?: (() => boolean | undefined) | undefined;
  /** This host can launch local Apps from the CLI. */
  localApps?: boolean | undefined;
  /** Open the renderer-owned all-command palette, when one exists. */
  showCommands?: (() => void | Promise<void>) | undefined;
}>;

/** Run a chosen command after the choosing command has settled. */
function runAfter(
  runtime: Pick<WhistleRuntime, "execute">,
  command: WhistleCommandKey | undefined,
  origin: WhistleExecutionInput["origin"],
) {
  if (command === undefined) return;
  setTimeout(() => {
    void runtime.execute(command, { origin });
  }, 0);
}

/**
 * `/help` lists the live commands (built-in and advertised) and runs the one
 * chosen; `/keys` does the same for key bindings; `/clear` empties the
 * composer.
 */
export function parakeetBuiltinCommands(
  runtime: Pick<WhistleRuntime, "snapshot" | "execute">,
  options: ParakeetBuiltinOptions,
): WhistleContribution["commands"] {
  return [
    {
      id: "help",
      title: "Help and first steps",
      category: "Advanced",
      projections: {
        help: { order: -3 },
        slash: { aliases: ["help"], order: -3 },
      },
      handler: async (input: WhistleExecutionInput) => {
        const firstSteps = [
          "login",
          "model",
          "new",
          "resume",
          "permissions",
          "theme",
          "reload",
          "keys",
          "goal",
          "clear",
        ];
        const rank = (alias: string) => {
          const index = firstSteps.indexOf(alias);
          return index < 0 ? firstSteps.length : index;
        };
        const commands = slashRegistry(runtime.snapshot())
          .filter(
            (command) =>
              command.alias !== "help" &&
              command.availability.status === "available",
          )
          .sort((left, right) => rank(left.alias) - rank(right.alias));
        if (input.interaction === undefined)
          return commands.map((command) => `/${command.alias}`);
        const chosen = await input.interaction.prompt({
          type: "choice",
          message: "Help",
          summary:
            options.hasModel?.() === true
              ? "Type a message to start. /model changes the model and thinking level."
              : options.hasModel?.() === false
                ? "First steps: /login to connect a model, then type a message."
                : "Type a message, or choose a command below.",
          body: options.localApps
            ? [
                "Enter send/select · Tab complete · Esc dismiss/stop",
                "Ctrl K shortcuts · Ctrl K Ctrl K all commands · /keys keys",
                "Try local Apps: fungi oyster try.",
              ].join("\n")
            : "Enter sends or selects · Tab completes · Esc dismisses or stops a turn. Ctrl K opens pane shortcuts; Ctrl K Ctrl K opens all commands. /keys lists key bindings.",
          options: [
            ...(options.showCommands === undefined
              ? []
              : [
                  {
                    value: "all-commands",
                    label: "All commands",
                    description: "Open the command palette",
                  },
                ]),
            ...commands.slice(0, 10).map((command) => ({
              value: command.commandId,
              label: `/${command.alias}`,
              description:
                [
                  command.description ??
                    (command.title.toLocaleLowerCase() ===
                    command.alias.toLocaleLowerCase()
                      ? undefined
                      : command.title),
                  ...command.keys,
                ]
                  .filter((part) => part !== undefined)
                  .join(" · ") || undefined,
            })),
          ],
        });
        if (chosen === "all-commands") {
          await options.showCommands?.();
          return undefined;
        }
        runAfter(
          runtime,
          commands.find((command) => command.commandId === chosen)?.command,
          input.origin,
        );
        return undefined;
      },
    },
    {
      id: "keys",
      title: "Show key bindings",
      category: "Advanced",
      projections: {
        help: { order: -2 },
        slash: { aliases: ["keys"], order: -2, consumesDraft: true },
      },
      handler: async (input: WhistleExecutionInput) => {
        const keys = keyBindings(runtime.snapshot());
        if (input.interaction === undefined)
          return keys.map(
            (row) =>
              `${row.keys} ${row.title}${row.description === undefined ? "" : ` · ${row.description}`}`,
          );
        if (keys.length === 0) {
          input.interaction.notify({
            type: "info",
            message: "No key bindings are active.",
          });
          return undefined;
        }
        const chosen = await input.interaction.prompt({
          type: "choice",
          message: "Key bindings",
          options: keys.map((row) => ({
            value: row.commandId,
            label: row.title,
            description: [row.keys, row.description]
              .filter((part) => part !== undefined)
              .join(" · "),
          })),
        });
        runAfter(
          runtime,
          keys.find((row) => row.commandId === chosen)?.command,
          input.origin,
        );
        return undefined;
      },
    },
    {
      id: "clear",
      title: "Clear the composer",
      category: "Advanced",
      projections: {
        help: { order: -1 },
        slash: { aliases: ["clear"], order: -1 },
      },
      handler: () => {
        options.clear();
      },
    },
  ];
}
