import type { Story, StoryDefault } from "@ladle/react";
import { awaitingFixtures } from "@fungi.computer/parakeet-testing";
import { createWhistleInteractionHost } from "@fungi.computer/whistle/interaction";
import type { PromptCommand } from "@fungi.computer/session-wire";
import { useMemo, useRef, useState } from "react";

import type { SlashCommandController } from "../src/commands/use-slash-commands.js";
import { createParakeetInteractions } from "../src/commands/interactions.js";
import {
  ChatComposer,
  type ChatComposerProps,
} from "../src/components/ChatComposer.js";
import { TimelineItem } from "../src/components/TimelineItem.js";
import {
  awaitingQueue,
  type AwaitingItem,
} from "../src/core/awaiting-answer.js";
import type { TimelineItem as TimelineRow } from "../src/store/types.js";
import { approvalCardCopy } from "../src/core/approval-decision.js";
import "@fungi.computer/caps/styles.css";
import "@fungi.computer/parakeet/styles.css";

export default { title: "Parakeet / Composer" } satisfies StoryDefault;

const start = Date.UTC(2026, 9, 27, 10, 24, 0);

const turns: readonly TimelineRow[] = [
  {
    id: "ask",
    kind: "user_message",
    status: "confirmed",
    at: start,
    text: "Set up note storage for the garden app.",
  },
  {
    id: "answer",
    kind: "assistant_message",
    pending: false,
    at: start + 6_000,
    thinking: "",
    text: "I can wire this up two ways, so I need a few decisions from you before I write any code.",
  },
];

/** Two tiny swatches drawn at runtime, standing in for pasted screenshots. */
function swatches(): NonNullable<PromptCommand["images"]> {
  const paint = (from: string, to: string) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    if (context !== null) {
      const fill = context.createLinearGradient(0, 0, 64, 64);
      fill.addColorStop(0, from);
      fill.addColorStop(1, to);
      context.fillStyle = fill;
      context.fillRect(0, 0, 64, 64);
    }
    return {
      type: "image" as const,
      mimeType: "image/png",
      data: canvas
        .toDataURL("image/png")
        .replace(/^data:image\/png;base64,/u, ""),
    };
  };
  return [paint("#7fb77e", "#2f6f4f"), paint("#f2b880", "#c8553d")];
}

/** A real Whistle host holding one fixture decision, as the composer receives it. */
/** An App's write card, worded by the real approval copy from the method's own label. */
function appWriteApproval(
  longPath = false,
): Pick<(typeof awaitingFixtures)[number], "kind" | "prompt"> {
  const path = longPath
    ? "/workspace/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/notes/../../.ssh/authorized_keys"
    : "/workspace/notes/garden.md";
  const inputJson = JSON.stringify({
    path,
    content: "# Garden\nMoss notes.",
    expectedContent: "# Garden\nOlder notes.",
  });
  const card = approvalCardCopy(
    {
      record: {
        recordId: "approval-1",
        revision: 1,
        requester: {
          displayName: "Shiitake",
          agentId: "agent-1",
          sessionId: "session-1",
          principalId: "agent-1",
        },
        module: "attachment-1",
        operation: "writeFile",
        access: "write",
        description: {
          subject: {
            displayName: "Inkcap",
            operationLabel: "Save a file on your Computer",
          },
          fields: [
            {
              label: "Content",
              value: JSON.stringify("# Garden\nMoss notes."),
            },
            {
              label: "Expected content",
              value: JSON.stringify("# Garden\nOlder notes."),
            },
            {
              label: "Path",
              value: JSON.stringify(path),
            },
          ],
          inputBytes: new TextEncoder().encode(inputJson).length,
          inputSha256: longPath
            ? "1c8cf860cba67290ece831604383282fa97350abf8a5ea9e3737c376ac9a82db"
            : "c1696cf7ea9e7351892bea5f7c3f950bd7bf7a12d19d6c5713351cc1577ac74b",
        },
        reversibility: "reversible",
        expiresAt: start + 600_000,
      },
      inputJson,
      canAnswer: true,
    },
    undefined,
    { width: 60, home: "/home/you", now: start },
  );
  return {
    kind: "approval",
    prompt: {
      type: "decision",
      message: card.content.title,
      summary: card.content.summary ?? "",
      facts: [...(card.content.facts ?? [])],
      details: [...(card.content.details ?? [])],
      options: [
        { value: "approve", label: "Approve once" },
        { value: "deny", label: "Deny" },
      ],
      other: {
        label: "Deny and say why…",
        placeholder: "A short reason for the Agent (optional)",
        maxLength: 512,
        blank: "deny",
      },
    },
  };
}

/** Literal shell punctuation is data, never executed by this fixture. */
function shellApproval(
  long = false,
): Pick<(typeof awaitingFixtures)[number], "kind" | "prompt"> {
  const base = appWriteApproval();
  const command = long
    ? "printf " + "reviewed-argument ".repeat(45) + "/important/end.txt"
    : "echo `rm -rf ~/w` \\\\server";
  const card = approvalCardCopy(
    {
      inputJson: "{}",
      canAnswer: true,
      record: {
        recordId: "shell-review",
        revision: 1,
        requester: {
          displayName: "Shiitake",
          agentId: "agent-1",
          sessionId: "session-1",
          principalId: "agent-1",
        },
        module: "exec",
        operation: "run",
        access: "external",
        description: {
          inputBytes: 2,
          inputSha256:
            "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
        },
        reversibility: "irreversible-external",
        expiresAt: start + 600000,
      },
    },
    {
      command,
      cwd: "/workspace",
      justification: "Review the exact command before allowing it",
      form: "shell",
      kind: "exec",
    },
    { width: 60, home: "/home/you", now: start },
  );
  return {
    kind: "approval",
    prompt: {
      ...base.prompt,
      message: card.content.title,
      summary: card.content.summary,
      body: card.content.body,
      bodyLabel: card.content.bodyLabel,
      facts: [...(card.content.facts ?? [])],
      details: [...(card.content.details ?? [])],
    },
  };
}

function waitingDecision(name: string): AwaitingItem {
  const fixture =
    name === "approval shell characters"
      ? shellApproval()
      : name === "approval long command"
        ? shellApproval(true)
        : name === "approval long path"
          ? appWriteApproval(true)
          : name === "approval app write"
            ? appWriteApproval()
            : awaitingFixtures.find((entry) => entry.name === name);
  if (fixture === undefined) throw new Error(`No awaiting fixture ${name}`);
  const host = createWhistleInteractionHost({ title: fixture.prompt.message });
  void host.begin().interaction.prompt(fixture.prompt);
  return { key: name, kind: fixture.kind, arrivedAt: start, host };
}

/** The Session's own commands behind the toolbar keys, as a host registers them. */
const registered = new Set(["model", "thinking", "compact"]);

function slashFor(item: AwaitingItem | undefined): SlashCommandController {
  const store = createParakeetInteractions();
  return {
    completion: { kind: "none" },
    open: false,
    selected: 0,
    hints: [],
    interactions: store.snapshot(),
    store,
    awaiting: {
      ...awaitingQueue(item === undefined ? [] : [item], new Set()),
    },
    move: () => false,
    highlight: () => undefined,
    complete: () => false,
    dismiss: () => false,
    submit: () => undefined,
    choose: () => undefined,
    available: (alias) => registered.has(alias),
    runCommand: () => undefined,
  };
}

const gardenTurns: readonly TimelineRow[] = [
  {
    id: "garden-ask",
    kind: "user_message",
    status: "confirmed",
    at: start,
    text: "Can you make me a game where a mushroom catches raindrops?",
  },
  {
    id: "garden-answer",
    kind: "assistant_message",
    pending: false,
    at: start + 6_000,
    thinking: "A catcher, falling drops, a score. Keep it small and quick.",
    text: [
      "Yes. I started with a garden, one mushroom and a rainy sky.",
      "",
      "- **Arrow keys** slide the cap left and right.",
      "- Every drop you catch grows the cap a little.",
      "- Miss three drops and the garden dries out.",
      "",
      "Open `garden.ts` to change the rain speed.",
    ].join("\n"),
  },
  {
    id: "garden-again",
    kind: "user_message",
    status: "confirmed",
    at: start + 90_000,
    text: "Make the rain slower, please.",
  },
  {
    id: "garden-reply",
    kind: "assistant_message",
    pending: false,
    at: start + 96_000,
    thinking: "",
    text: "Done. The rain now falls about half as fast, and the cap grows a little more with each catch.",
  },
];

type Scene = Readonly<{
  turns?: readonly TimelineRow[];
  status?: ChatComposerProps["status"];
  draft?: string;
  images?: boolean;
  decision?: string;
}>;

/** The chat page around the composer: the timeline above, the composer docked below. */
function page(scene: Scene): Story {
  return () => {
    const [status, setStatus] = useState(scene.status ?? "idle");
    const [draft, setDraft] = useState(scene.draft ?? "");
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [images, setImages] = useState(() =>
      scene.images === true ? swatches() : undefined,
    );
    const slash = useMemo(
      () =>
        slashFor(
          scene.decision === undefined
            ? undefined
            : waitingDecision(scene.decision),
        ),
      [],
    );
    const busy = status !== "idle" && status !== "error";
    return (
      <div
        className="fixed inset-0 flex flex-col bg-base-100"
        data-composer-page=""
      >
        <div
          className="parakeet prose min-h-0 w-full max-w-none flex-1 overflow-y-auto px-md py-md"
          style={
            scene.turns === undefined
              ? undefined
              : { maxWidth: "48rem", marginInline: "auto" }
          }
        >
          {(scene.turns ?? turns).map((item) => (
            <div data-parakeet-entry={item.kind} key={item.id}>
              <TimelineItem item={item} />
            </div>
          ))}
        </div>
        <ChatComposer
          queuedRecall={{
            images,
            recallState: { kind: "idle" },
            recall: () => Promise.resolve("empty"),
          }}
          onImagesChange={setImages}
          draft={draft}
          model={{ provider: "openai", model: "gpt-6-luna" }}
          status={status}
          viewState={busy ? { kind: "responding" } : { kind: "idle" }}
          textareaRef={textareaRef}
          onChange={setDraft}
          onSend={() => {
            setStatus("streaming");
            setDraft("");
          }}
          onAbort={() => {
            setStatus("idle");
          }}
          usage={{ tokens: 18_452, cost: 0.0347 }}
          context={{ tokens: 12_345, window: 200_000 }}
          slash={slash}
        />
      </div>
    );
  };
}

export const Empty = page({});
/** A short conversation with the composer ready for the next message. */
export const Conversation = page({
  turns: gardenTurns,
  draft: "Add a score counter in the corner",
});
export const TypingMultiLine = page({
  draft:
    "Use SQLite for now.\n\n- Keep notes on this computer.\n- One table per garden bed.\n- Show me the schema before you write the migration.",
});
export const Running = page({ status: "streaming" });
export const RunningWithDraft = page({
  status: "streaming",
  draft: "When this finishes, add keyboard controls.",
});
export const Attachments = page({
  images: true,
  draft: "These are the two bed layouts I sketched.",
});
export const QuestionTakeover = page({ decision: "single" });
export const ApprovalTakeover = page({
  decision: "approval",
});
export const ApprovalAppWrite = page({ decision: "approval app write" });

/** Pick a phone photo with Attach; resizing finishes before the draft receives it. */
export const AttachPhonePhoto = page({
  draft: "What is growing in this photo?",
});

export const ApprovalShellCharacters = page({
  decision: "approval shell characters",
});
export const ApprovalLongPath = page({ decision: "approval long path" });
export const ApprovalLongCommand = page({ decision: "approval long command" });
