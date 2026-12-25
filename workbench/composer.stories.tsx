import type { Story, StoryDefault } from "@ladle/react";
import { awaitingFixtures } from "@fungi.computer/parakeet-testing";
import { createWhistleInteractionHost } from "@fungi.computer/whistle/interaction";
import type { PromptCommand } from "@fungi.computer/session-wire";
import { useMemo, useRef, useState, useSyncExternalStore } from "react";

import type { SlashCommandController } from "../src/commands/use-slash-commands.js";
import {
  createParakeetInteractions,
  type ParakeetInteractions,
} from "../src/commands/interactions.js";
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
import type {
  ApprovalAnswerInput,
  ApprovalFacts,
  ApprovalReview,
  ApprovalSource,
} from "../src/core/approval-decision.js";
import { useApprovalAwaiting } from "../src/use-approval-awaiting.js";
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
type Waiting = Readonly<{
  id: string;
  inputJson: string;
  subject: NonNullable<ApprovalFacts["record"]["description"]["subject"]>;
  reversibility?: string;
  review?: ApprovalReview;
}>;

const notes = JSON.stringify({
  path: "/workspace/notes/garden.md",
  content: "# Garden\nMoss notes.",
  expectedContent: "# Garden\nOlder notes.",
});
/** Literal shell punctuation is data, never executed by this fixture. */
const shell = (command: string): Waiting => ({
  id: "shell",
  inputJson: "{}",
  subject: {
    origin: "host",
    displayName: "Computer",
    operationLabel: "Run a command",
  },
  reversibility: "irreversible-external",
  review: {
    form: "shell",
    kind: "exec",
    command,
    cwd: "/home/you/garden",
    justification: "Check the garden's own tests before the change",
    prefix: ["pnpm", "test"],
    alwaysAllowCoverage:
      "Any Agent in this project can then run “pnpm test …” without asking.",
  },
});
const appWrite: Waiting = {
  id: "app-write",
  inputJson: notes,
  subject: {
    origin: "app",
    displayName: "Inkcap",
    operationLabel: "Save a file on your Computer",
  },
};
const awaitingApprovals = {
  command: [shell("pnpm test --run garden")],
  "app write": [appWrite],
  "shell characters": [shell("echo `rm -rf ~/w` \\\\server")],
  "long path": [
    {
      ...appWrite,
      id: "long-path",
      inputJson: JSON.stringify({
        path: `/workspace/${"notes/".repeat(60)}../../.ssh/authorized_keys`,
        content: "# Garden",
      }),
    },
  ],
  "long command": [
    shell(
      Array.from(
        { length: 12 },
        (_, at) => `printf 'bed %s' ${String(at + 1)} >> garden.txt`,
      ).join("\n"),
    ),
  ],
  "too big": [{ ...appWrite, inputJson: JSON.stringify("x".repeat(200_001)) }],
  several: [
    shell("pnpm test --run garden"),
    appWrite,
    {
      ...appWrite,
      id: "third",
      inputJson: JSON.stringify({ path: "/workspace/notes/pond.md" }),
    },
  ],
} satisfies Record<string, readonly Waiting[]>;

/** Every answer the page sent, for the browser proof. */
const sent: ApprovalAnswerInput[] = [];
Reflect.set(globalThis, "approvalAnswers", sent);

/** The real owner of one waiting request; an answer removes it. */
function WaitingApproval({
  waiting,
  order,
  store,
}: Readonly<{
  waiting: Waiting;
  order: number;
  store: ParakeetInteractions;
}>) {
  const [source] = useState(() => {
    const listeners = new Set<() => void>();
    let view: ApprovalFacts | undefined = {
      inputJson: waiting.inputJson,
      canAnswer: true,
      fingerprint: "f".repeat(64),
      record: {
        recordId: waiting.id,
        revision: 1,
        requester: {
          displayName: "Gardener",
          agentId: "agent-1",
          sessionId: "session-1",
          principalId: "agent-1",
        },
        module: "attachment-1",
        operation: "write",
        access: "write",
        description: {
          subject: waiting.subject,
          inputBytes: new TextEncoder().encode(waiting.inputJson).length,
          inputSha256: "0123456789abcdef".repeat(4),
        },
        reversibility: waiting.reversibility ?? "reversible",
        requestedAt: order,
        expiresAt: Date.now() + 3_600_000,
      },
    };
    const owner: ApprovalSource = {
      snapshot: () => view,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      review: waiting.review,
      family: undefined,
      answer: (input) => {
        sent.push(input);
        view = undefined;
        for (const listener of listeners) listener();
        return Promise.resolve({ kind: "answered" });
      },
    };
    return owner;
  });
  useApprovalAwaiting({
    source,
    store,
    home: "/home/you",
    width: 72,
    noteLimit: 512,
    onFailure: () => undefined,
  });
  return null;
}

function waitingDecision(name: string): AwaitingItem {
  const fixture = awaitingFixtures.find((entry) => entry.name === name);
  if (fixture === undefined) throw new Error(`No awaiting fixture ${name}`);
  const host = createWhistleInteractionHost({ title: fixture.prompt.message });
  void host.begin().interaction.prompt(fixture.prompt);
  return { key: name, arrivedAt: start, host };
}

/** The Session's own commands behind the toolbar keys, as a host registers them. */
const registered = new Set(["model", "thinking", "compact"]);

function slashFor(
  item: AwaitingItem | undefined,
  store: ParakeetInteractions,
): SlashCommandController {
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
    submitNow: () => undefined,
    choose: () => undefined,
    available: (alias) => registered.has(alias),
    registered: (alias) => registered.has(alias),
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
  approvals?: keyof typeof awaitingApprovals;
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
    const [store] = useState(createParakeetInteractions);
    const base = useMemo(
      () =>
        slashFor(
          scene.decision === undefined
            ? undefined
            : waitingDecision(scene.decision),
          store,
        ),
      [store],
    );
    const interactions = useSyncExternalStore(store.subscribe, store.snapshot);
    const slash = useMemo(
      () => ({ ...base, interactions }),
      [base, interactions],
    );
    const busy = status !== "idle" && status !== "error";
    return (
      <div
        className="fixed inset-0 flex flex-col bg-base-100"
        data-composer-page=""
      >
        {scene.approvals === undefined
          ? null
          : awaitingApprovals[scene.approvals].map((waiting, order) => (
              <WaitingApproval
                key={waiting.id}
                order={order}
                store={store}
                waiting={waiting}
              />
            ))}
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
export const ApprovalCommand = page({
  approvals: "command",
  draft: "Also check the pond while you are there",
});
export const ApprovalAppWrite = page({ approvals: "app write" });
export const ApprovalShellCharacters = page({ approvals: "shell characters" });
export const ApprovalLongPath = page({ approvals: "long path" });
export const ApprovalLongCommand = page({ approvals: "long command" });
export const ApprovalTooBig = page({ approvals: "too big" });
export const ApprovalSeveral = page({ approvals: "several" });

/** Pick a phone photo with Attach; resizing finishes before the draft receives it. */
export const AttachPhonePhoto = page({
  draft: "What is growing in this photo?",
});
