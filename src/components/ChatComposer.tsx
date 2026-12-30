import { chatFileSize } from "../core/chat-files.js";
import type { ModelPreference } from "@fungi.computer/session-wire/model-preference";
import {
  brainNames,
  type BrainLevel,
} from "@fungi.computer/shiitake/model-list";
import { turnIsRunning, waitsForCredit } from "../core/session-view-state.js";
import {
  fitPromptImages,
  promptImageBudget,
  PromptImageError,
  promptImageNotice,
} from "../core/prompt-image-fit.js";
import { reportFailure } from "../lib/failure.js";
import { formatTokens } from "../core/format-tokens.js";
import { composerModelName } from "../core/composer-model-name.js";
import { formatContextUsage } from "../core/format-context.js";
import { expectsHardwareKeyboard } from "@fungi.computer/caps/lib/hardware-keyboard";
import { isImeComposing } from "@fungi.computer/caps/lib/ime";
import { SendAction } from "@fungi.computer/caps/components/send-action";
import { formatMoney } from "@fungi.computer/caps/lib/format-money";
import { Status } from "@fungi.computer/caps/components/status";
import { Button } from "@fungi.computer/caps/components/button";
import { IconButton } from "@fungi.computer/caps/components/icon-button";
import { KeycapButton } from "@fungi.computer/caps/components/keycap";
import { ComposerModelKey } from "./ComposerModelKey.js";
import {
  StatusTrayList,
  StatusTrayRow,
  type StatusTrayItem,
} from "@fungi.computer/caps/blocks/status-tray";
import { Paperclip, Plus, SlidersHorizontal, X } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { Textarea } from "@fungi.computer/caps/components/textarea";
import type {
  PromptDelivery,
  SessionContext,
} from "@fungi.computer/session-wire";
import { formatHints } from "../commands/hints.js";
import type { SlashCommandController } from "../commands/use-slash-commands.js";
import type {
  ComposerController,
  ParakeetStatus,
  ParakeetSessionViewState,
} from "../conversation.js";
import { emptyApprovalQueue } from "../core/approval-card.js";
import { useAskedTakeover } from "../use-asked-takeover.js";
import { completionFieldProps, completionKeyAction } from "./CompletionMenu.js";
import { ApprovalCard, focusApprovalCard, WorkCards } from "./ApprovalCard.js";
import { busyAnnouncement, ComposerBusy } from "./ComposerBusy.js";
import { DecisionComposer } from "./DecisionComposer.js";
import { SlashMenu } from "./SlashMenu.js";
import {
  ComposerShell,
  composerSendState,
  useComposerTextareaSize,
  type ComposerShellRow,
} from "./ComposerShell.js";

type StatusPresentation = Readonly<{
  /** Whether work is active, so the send key offers Stop, or Queue over a draft. */
  busy: boolean;
  tone: "error" | "neutral" | "success" | "warning";
}>;

const presentations = {
  connecting: {
    busy: false,
    tone: "neutral",
  },
  cancelling: {
    busy: true,
    tone: "warning",
  },
  error: {
    busy: false,
    tone: "error",
  },
  idle: {
    busy: false,
    tone: "neutral",
  },
  queued: {
    busy: true,
    tone: "warning",
  },
  retrying: {
    busy: true,
    tone: "warning",
  },
  sending: {
    busy: true,
    tone: "success",
  },
  streaming: {
    busy: true,
    tone: "success",
  },
  thinking: {
    busy: true,
    tone: "warning",
  },
  // Not at rest as far as this version can tell, so Stop stays there.
  unknown: {
    busy: true,
    tone: "neutral",
  },
  disconnected: {
    busy: false,
    tone: "neutral",
  },
} as const satisfies Record<ParakeetStatus, StatusPresentation>;

export type ChatComposerModel = Readonly<{
  model: string;
  provider: string;
  /** The host's own name for it; absent, the maintained catalog's. */
  name?: string;
  reasoning?: ModelPreference["reasoning"] | "default";
  brain?: BrainLevel | undefined;
}>;
export type ChatComposerUsage = Readonly<{ cost: number; tokens: number }>;
type ComposerFooterProps = {
  statusChips?: readonly string[] | undefined;
  model?: ChatComposerModel;
  status: ParakeetStatus;
  /** Session owner readout, separate from local prompt admission. */
  viewState: ParakeetSessionViewState;
  /**
   * An open item waits on the person, such as an unanswered question. A turn
   * that simply ended waits on no one and reads "waiting for you" only then.
   */
  waitingOnYou?: boolean | undefined;
  usage?: ChatComposerUsage;
  context?: SessionContext;
};

export type ChatComposerProps = {
  /** Undefined for visitor composers without a caller-owned pending queue. */
  queuedRecall:
    Pick<ComposerController, "recall" | "recallState" | "images"> | undefined;
  /** Caller-owned prompt hint; omitted for the ordinary Session composer. */
  placeholder?: string | undefined;
  /** Hide internal model, usage and status readouts for visitors. */
  showFooter?: boolean;
  /** Display-only status text supplied by the conversation's admitted entries. */
  statusChips?: readonly string[] | undefined;
  actionVariant?: "primary" | "outline" | undefined;
  draft: string;
  model?: ChatComposerModel | undefined;
  onAbort: () => void;
  onChange: (value: string) => void;
  /** Submit the draft; `followUp` while a run is active, otherwise `steer`. */
  onSend: (delivery: PromptDelivery) => void;
  /** Send so that a running Agent reads it now; undefined where it cannot. */
  onSendNow?: (() => void) | undefined;
  admissionError?: ComposerController["admissionError"];
  status: ParakeetStatus;
  /** Session owner readout, separate from local prompt admission. */
  viewState: ParakeetSessionViewState;
  /** An open item waits on the person; an ended turn alone does not. */
  waitingOnYou?: boolean | undefined;
  textareaRef: RefObject<HTMLTextAreaElement>;
  usage?: ChatComposerUsage | undefined;
  /** Context use the Session's compaction measures, once known. */
  context?: SessionContext | undefined;
  /** Parakeet's slash controller; the composer only draws and forwards keys. */
  slash?: SlashCommandController | undefined;
  /** Replace the images riding with the draft; omitted, the composer offers no Attach key. */
  onImagesChange?: ((images: ComposerController["images"]) => void) | undefined;
  /**
   * Files riding with the draft, where the host saves them on the Agent's
   * Computer. Omitted, the Attach key takes pictures only.
   */
  attachments?:
    | Readonly<{
        files: ComposerController["files"];
        onAttach: (files: readonly File[]) => void;
        onRemove: (key: string) => void;
      }>
    | undefined;
};

const noImages = [] as const;
const noFiles = [] as const;

function HostComposerTextarea({
  placeholder,
  onChange,
  onSend,
  onSendNow,
  onAbort,
  slash,
  slashListId,
  textareaId,
  textareaRef,
  value,
  queuedRecall,
  hasFiles,
}: {
  /** Files on the draft are input too: Enter sends them, Up leaves them. */
  hasFiles: boolean;
  queuedRecall: ChatComposerProps["queuedRecall"];
  placeholder: string | undefined;
  onChange: (value: string) => void;
  onSend: () => void;
  onSendNow: (() => void) | undefined;
  /** What Esc stops; undefined leaves Esc to the browser. */
  onAbort: (() => void) | undefined;
  slash: SlashCommandController | undefined;
  slashListId: string;
  textareaId: string;
  textareaRef: RefObject<HTMLTextAreaElement>;
  value: string;
}) {
  const latestValue = useRef(value);
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  latestValue.current = value;
  const recallState = queuedRecall?.recallState;
  const recalling = recallState?.kind === "recalling";
  useLayoutEffect(() => {
    if (recallState?.kind !== "restored") return;
    setHistoryIndex(-1);
    const textarea = textareaRef.current;
    if (textarea !== null)
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, [recallState, textareaRef]);

  useComposerTextareaSize(textareaRef, value);

  const saveAndSend = useCallback((send: () => void) => {
    const draft = latestValue.current.trim();
    send();
    if (draft)
      setHistory((previous) =>
        previous.at(-1) === draft ? previous : [...previous, draft],
      );
    setHistoryIndex(-1);
  }, []);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (isImeComposing(event)) return;
      if (recalling) return;
      if (slash?.open === true) {
        const action = completionKeyAction(event);
        const handled =
          action === "next"
            ? slash.move(1)
            : action === "previous"
              ? slash.move(-1)
              : event.key === "Tab"
                ? slash.complete()
                : action === "dismiss"
                  ? slash.dismiss()
                  : false;
        if (handled) {
          event.preventDefault();
          return;
        }
      }
      if (event.key === "Escape" && onAbort !== undefined) {
        event.preventDefault();
        onAbort();
        return;
      }
      if (
        queuedRecall !== undefined &&
        event.key === "ArrowUp" &&
        !event.repeat &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        slash?.open !== true &&
        latestValue.current === "" &&
        (queuedRecall.images?.length ?? 0) === 0 &&
        !hasFiles &&
        document.activeElement === event.currentTarget
      ) {
        event.preventDefault();
        const input = event.currentTarget;
        void queuedRecall.recall().then((outcome) => {
          if (
            outcome !== "empty" ||
            !input.isConnected ||
            input.value !== "" ||
            textareaRef.current !== input ||
            history.length === 0
          )
            return;
          const next =
            historyIndex === -1 ? history.length - 1 : historyIndex - 1;
          const entry = history[next];
          if (entry !== undefined) {
            setHistoryIndex(next);
            onChange(entry);
          }
        });
        return;
      }
      if (
        onSendNow !== undefined &&
        event.key === "Enter" &&
        !event.repeat &&
        (event.ctrlKey || event.metaKey)
      ) {
        event.preventDefault();
        saveAndSend(onSendNow);
        return;
      }
      if (
        event.key === "Enter" &&
        !event.shiftKey &&
        expectsHardwareKeyboard()
      ) {
        event.preventDefault();
        if (
          latestValue.current.trim() !== "" ||
          (queuedRecall?.images?.length ?? 0) > 0 ||
          hasFiles
        )
          saveAndSend(onSend);
        return;
      }
      if (
        event.key === "ArrowUp" &&
        textareaRef.current?.selectionStart === 0 &&
        history.length > 0 &&
        (historyIndex === -1 || historyIndex > 0)
      ) {
        event.preventDefault();
        const next =
          historyIndex === -1 ? history.length - 1 : historyIndex - 1;
        setHistoryIndex(next);
        const entry = history[next];
        if (entry !== undefined) onChange(entry);
        return;
      }
      if (event.key === "ArrowDown" && historyIndex !== -1) {
        event.preventDefault();
        const next = historyIndex + 1;
        if (next >= history.length) {
          setHistoryIndex(-1);
          onChange("");
        } else {
          setHistoryIndex(next);
          const entry = history[next];
          if (entry !== undefined) onChange(entry);
        }
      }
    },
    [
      history,
      historyIndex,
      onAbort,
      onChange,
      onSend,
      onSendNow,
      saveAndSend,
      slash,
      textareaRef,
      queuedRecall,
      recalling,
      hasFiles,
    ],
  );
  const listOpen =
    slash?.open === true && slash.completion.kind !== "none"
      ? slash.completion.items.length > 0
      : false;

  return (
    <>
      <label className="sr-only" htmlFor={textareaId}>
        Message
      </label>
      <Textarea
        aria-describedby={
          [
            slash === undefined ? undefined : `${textareaId}-guidance`,
            queuedRecall === undefined
              ? undefined
              : `${textareaId}-recall-guidance`,
          ]
            .filter((id) => id !== undefined)
            .join(" ") || undefined
        }
        aria-busy={recalling}
        readOnly={recalling}
        {...(slash === undefined
          ? {}
          : completionFieldProps({
              open: listOpen,
              listId: slashListId,
              selected: slash.selected,
            }))}
        className="font-sans text-base-content"
        data-composer-input=""
        id={textareaId}
        onChange={(event) => {
          onChange(event.target.value);
          setHistoryIndex(-1);
        }}
        onKeyDown={onKeyDown}
        placeholder={placeholder ?? "Message agent…"}
        ref={textareaRef}
        rows={1}
        value={value}
      />
      {queuedRecall === undefined ? null : (
        <span id={`${textareaId}-recall-guidance`} className="sr-only">
          Press Up on an empty composer to recall your newest queued message.
        </span>
      )}
    </>
  );
}

/** Full Session readout for announcements; the footer only draws attention states. */
export function sessionReadout(
  status: ParakeetStatus,
  view: ParakeetSessionViewState,
): string {
  if (view.kind === "connecting") return "connecting";
  if (view.kind === "disconnected") return "unavailable";
  if (status === "sending") return "sending prompt";
  if (
    status === "queued" &&
    (view.kind === "idle" ||
      view.kind === "waiting_for_you" ||
      view.kind === "error")
  )
    return "prompt accepted";
  switch (view.kind) {
    case "waiting_for_you":
      return "waiting for you";
    case "responding":
      return "writing";
    case "running_tool":
      return "executing";
    case "retrying":
      if (waitsForCredit(view)) return "waiting for credit";
      return `retrying ${String(view.attempt)}/${String(view.maxAttempts)}`;
    case "error":
      return "failed";
    case "queued":
      return "queued";
    case "cancelling":
      return "cancelling";
    case "compacting":
      return "compacting";
    case "thinking":
      return "thinking";
    case "unknown":
      return "unknown";
    case "idle":
      return "idle";
  }
}

/** The Session's settings the composer can open, by the slash alias that owns them. */
const settingsCommands = [
  { alias: "thinking", label: "Thinking level…" },
  { alias: "compact", label: "Compact context" },
] as const;

/** One native row control for every command in the composer settings tray. */
function ComposerSettingsAction({
  label,
  detail,
  onChoose,
}: {
  label: string;
  detail?: string;
  onChoose: () => void;
}) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className="composer-settings-action"
      onClick={onChoose}
    >
      <span>{label}</span>
      {detail === undefined ? null : (
        <span className="composer-settings-detail">{detail}</span>
      )}
    </Button>
  );
}

/** A turn runs, or a message is on its way to one: the dot shows it all. */
function agentIsBusy(
  status: ParakeetStatus,
  viewState: ParakeetSessionViewState,
): boolean {
  return (
    turnIsRunning(viewState.kind) || status === "sending" || status === "queued"
  );
}

/**
 * Session controls and Settings content; ComposerShell owns their row.
 */
function useComposerRow({
  showFooter,
  statusChips,
  model,
  status,
  viewState,
  waitingOnYou,
  usage,
  context,
  slash,
  attach,
  send,
}: ComposerFooterProps &
  Readonly<{
    showFooter: boolean;
    slash: SlashCommandController | undefined;
    attach: ReactNode;
    send: ReactNode;
  }>): ComposerShellRow | undefined {
  const [openId, setOpenId] = useState<string | null>(null);
  // Footer visibility belongs here, before deriving any internal readouts.
  if (!showFooter) return undefined;
  const tone =
    viewState.kind === "error" ? "error" : presentations[status].tone;
  // Admission must not replace an outstanding owner attention readout.
  const label = sessionReadout("idle", viewState);
  const needsAttention =
    (viewState.kind === "waiting_for_you" && waitingOnYou === true) ||
    viewState.kind === "error";
  const modelName =
    model === undefined
      ? undefined
      : `${model.name ?? composerModelName(model)}${model.reasoning === undefined ? "" : ` · ${model.reasoning}`}`;
  const canPickModel = slash?.available("model") === true;
  const brainName =
    model?.brain === undefined ? "" : `, ${brainNames[model.brain]}`;
  const contextText =
    context === undefined ? undefined : formatContextUsage(context);
  const usageText =
    usage === undefined
      ? undefined
      : `${formatTokens(usage.tokens)} · ${formatMoney(usage.cost)}`;
  const commands = settingsCommands.filter(
    ({ alias }) => slash?.available(alias) === true,
  );
  const work = slash?.interactions.work ?? [];
  const running = agentIsBusy(status, viewState);
  const items: StatusTrayItem[] =
    usageText === undefined &&
    contextText === undefined &&
    commands.length === 0 &&
    modelName === undefined
      ? []
      : [
          {
            id: "settings",
            label: (
              <span className="composer-settings-chip">
                <SlidersHorizontal aria-hidden="true" />
                <span className="composer-settings-label">Settings</span>
              </span>
            ),
            accessibleLabel: "Session settings",
            title: "Settings",
            content: (
              <StatusTrayList className="composer-settings">
                {modelName === undefined ? null : canPickModel ? (
                  <ComposerSettingsAction
                    label="Model"
                    detail={modelName}
                    onChoose={() => {
                      setOpenId(null);
                      slash.runCommand("model");
                    }}
                  />
                ) : (
                  <StatusTrayRow primary="Model" secondary={modelName} />
                )}
                {contextText === undefined ? null : (
                  <StatusTrayRow
                    primary="Context"
                    secondary={contextText}
                    title="Context used / model context"
                  />
                )}
                {usageText === undefined ? null : (
                  <StatusTrayRow primary="Usage" secondary={usageText} />
                )}
                {commands.map(({ alias, label: commandLabel }) => (
                  <ComposerSettingsAction
                    key={alias}
                    label={commandLabel}
                    onChoose={() => {
                      setOpenId(null);
                      slash?.runCommand(alias);
                    }}
                  />
                ))}
              </StatusTrayList>
            ),
          },
        ];
  return {
    items,
    openId,
    onOpenChange: setOpenId,
    action: send,
    controls: (
      <>
        {attach}
        {modelName === undefined ? (
          slash?.registered("model") === true ? (
            // A new chat's first reply names its model. The key is there from
            // the start, about as wide, so the row doesn't move under a hand.
            // While the models load, or when none can, a press says so.
            <ComposerModelKey
              aria-label="Choose a model"
              aria-haspopup="dialog"
              className="parakeet-composer-model-key-unnamed"
              label="Model"
              onClick={() => {
                slash.runCommand("model");
              }}
              title="Choose a model"
            />
          ) : null
        ) : (
          <ComposerModelKey
            aria-label={`Model: ${modelName}${brainName}. ${canPickModel ? "Change model" : "Open settings"}`}
            brain={model?.brain}
            aria-haspopup="dialog"
            {...(canPickModel ? {} : { expanded: openId === "settings" })}
            label={modelName}
            onClick={() => {
              if (canPickModel) slash.runCommand("model");
              else setOpenId((id) => (id === "settings" ? null : "settings"));
            }}
            title={canPickModel ? "Change model" : `${modelName} · Settings`}
          />
        )}
        {statusChips?.map((chip, index) => (
          <span
            key={index}
            className="composer-status-chip min-w-0 truncate"
            title={chip}
          >
            {chip}
          </span>
        ))}
      </>
    ),
    status: (
      <ComposerBusy
        running={running}
        work={work}
        attention={
          needsAttention ? (
            <Status
              className="parakeet-composer-status"
              label={<span className="composer-attention-label">{label}</span>}
              title={label}
              tone={tone}
            />
          ) : undefined
        }
      />
    ),
    readout:
      usageText === undefined ? undefined : (
        <span title="Tokens · cost">{usageText}</span>
      ),
  };
}

/** The picture types the Agent reads. */
const attachableImages = ["image/png", "image/jpeg", "image/gif", "image/webp"];

const fileStates = {
  uploading: "Uploading…",
  starting: "Starting the Computer…",
  failed: "Not attached",
} as const;

/** One row per file riding with the draft: name, size, progress and remove. */
function ComposerFiles({
  files,
  onRemove,
}: Readonly<{
  files: ComposerController["files"];
  onRemove: (key: string) => void;
}>) {
  return (
    <ul aria-label="Attached files" className="composer-files">
      {files.map((file) => (
        <li key={file.key} data-state={file.state}>
          {file.state === "uploading" || file.state === "starting" ? (
            <span
              aria-hidden="true"
              className="loading loading-spinner loading-xs"
            />
          ) : (
            <Paperclip aria-hidden="true" />
          )}
          <span className="composer-file-name" title={file.name}>
            {file.name}
          </span>
          <span className="composer-file-detail" role="status">
            {file.state === "saved"
              ? chatFileSize(file.size)
              : `${chatFileSize(file.size)} · ${fileStates[file.state]}`}
          </span>
          <IconButton
            aria-label={`Remove ${file.name}`}
            icon={<X />}
            onClick={() => {
              onRemove(file.key);
            }}
            size="xs"
            variant="ghost"
          />
        </li>
      ))}
    </ul>
  );
}

/** A picked picture still being resized to fit the message. */
type PreparingPicture = Readonly<{
  file: File;
  done: boolean;
  /** The draft it was picked for. */
  owner: ChatComposerProps["onImagesChange"];
}>;

/** One row per picked picture until the tiles stand in for them. */
function PreparingPictures({
  pictures,
}: Readonly<{ pictures: readonly PreparingPicture[] }>) {
  return (
    <ul aria-label="Preparing pictures" className="composer-files">
      {pictures.map(({ file, done }, index) => (
        <li key={index}>
          {done ? (
            <Paperclip aria-hidden="true" />
          ) : (
            <span
              aria-hidden="true"
              className="loading loading-spinner loading-xs"
            />
          )}
          <span className="composer-file-name" title={file.name}>
            {file.name}
          </span>
          <span className="composer-file-detail" role="status">
            {done ? "Ready" : "Preparing…"}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Images riding with the draft, drawn as small tiles above the text. */
function ComposerAttachments({
  images,
  onRemove,
}: Readonly<{
  images: NonNullable<ComposerController["images"]>;
  onRemove: ((index: number) => void) | undefined;
}>) {
  return (
    <ul aria-label="Attached images" className="composer-attachments">
      {images.map((image, index) => (
        <li key={index}>
          <img
            alt={`Attached image ${String(index + 1)}`}
            className="mask mask-squircle"
            src={`data:${image.mimeType};base64,${image.data}`}
          />
          {onRemove === undefined ? null : (
            <IconButton
              aria-label={`Remove attached image ${String(index + 1)}`}
              className="composer-attachment-remove"
              icon={<X />}
              onClick={() => {
                onRemove(index);
              }}
              size="xs"
              variant="outline"
            />
          )}
        </li>
      ))}
    </ul>
  );
}

export const ChatComposer = memo(function ChatComposer({
  queuedRecall,
  onImagesChange,
  attachments,
  placeholder,
  showFooter = true,
  statusChips,
  actionVariant = "primary",
  draft,
  admissionError,
  model,
  onAbort,
  onChange,
  onSend,
  onSendNow,
  status,
  viewState,
  waitingOnYou,
  textareaRef,
  usage,
  context,
  slash,
}: ChatComposerProps) {
  const textareaId = useId();
  const slashListId = `${textareaId}-commands`;
  const fileInput = useRef<HTMLInputElement>(null);
  const { busy } = presentations[status];
  // A waiting decision owns this dock; the ordinary draft remains in its owner.
  const takeover = useAskedTakeover(slash?.awaiting.current);
  const takeoverKey = takeover?.key;
  const dock = useRef<HTMLDivElement>(null);
  const approvals = slash?.interactions.approvals ?? emptyApprovalQueue;
  const approval = approvals.current;
  // Each request is announced once: a later one only changes the number.
  const announced = useRef<Readonly<{ key: string; text: string }>>();
  if (approval === undefined) announced.current = undefined;
  else if (announced.current?.key !== approval.key)
    announced.current = {
      key: approval.key,
      text: `${approval.snapshot().copy.heading}. ${String(approvals.position)} of ${String(approvals.cards.length)}.`,
    };
  const toast = slash?.store.toast;
  const refuse = useCallback(
    (message: string) => toast?.({ variant: "error", message }) === true,
    [toast],
  );
  // A full queue is a toast naming the limit, never text above the field.
  useEffect(() => {
    if (admissionError === undefined) return;
    toast?.({
      variant: "error",
      message:
        "32 messages are already waiting to send, so this one was not added. Wait for some to send, then try again.",
    });
  }, [admissionError, toast]);
  // A question never takes the message field: a person in it keeps the field
  // and the keys, and may send as usual while the question waits. The card
  // takes the keys only when nothing else has them, or when asked to.
  const requests = slash?.interactions.awaiting.requests ?? 0;
  const seenRequests = useRef(requests);
  const seenTakeover = useRef<string | undefined>(undefined);
  const restoreFocus = useRef(false);
  const takesFocus = useRef(false);
  const asked = takeoverKey !== undefined && seenRequests.current !== requests;
  if (seenTakeover.current !== takeoverKey || asked) {
    if (takeoverKey !== undefined) seenRequests.current = requests;
    seenTakeover.current = takeoverKey;
    const inField = document.activeElement === textareaRef.current;
    const nowhere =
      document.activeElement === null ||
      document.activeElement === document.body;
    takesFocus.current =
      takeoverKey !== undefined && (nowhere || (asked && inField));
    if (takeoverKey !== undefined) restoreFocus.current = inField;
  }
  const returnsFocus = restoreFocus.current;
  useEffect(() => {
    if (takeoverKey === undefined && returnsFocus) textareaRef.current?.focus();
  }, [takeoverKey, returnsFocus, textareaRef]);
  const images = queuedRecall?.images ?? noImages;
  const imageNotice = promptImageNotice(images);
  /** Picks still being fitted; a message never leaves while one is. */
  const fitting = useRef(0);
  const fitQueue = useRef(Promise.resolve(true));
  const latestDraft = useRef({ draft, images });
  latestDraft.current = { draft, images };
  const [picks, setPicks] = useState<readonly PreparingPicture[]>([]);
  const preparing = picks.filter(({ owner }) => owner === onImagesChange);
  const latestChange = useRef(onImagesChange);
  latestChange.current = onImagesChange;
  const refuseImages = (cause: unknown, name?: string) => {
    reportFailure(
      cause instanceof PromptImageError
        ? `fit prompt images (${cause.code})`
        : "fit prompt images",
      cause,
    );
    const why =
      cause instanceof Error
        ? cause.message
        : "The browser could not resize the attached image.";
    refuse(name === undefined ? why : `${name} was not attached. ${why}`);
  };
  const markDone = (file: File) => {
    setPicks((rows) =>
      rows.map((row) => (row.file === file ? { ...row, done: true } : row)),
    );
  };
  /** Fit the draft's pictures and the picked ones to the message as it is now. */
  const fitDraftImages = async (picked: readonly File[]) => {
    try {
      // The draft may move while a phone resizes; fit again to what it became.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const snapshot = latestDraft.current;
        const failed: [File, unknown][] = [];
        const fitted = await fitPromptImages(
          snapshot.draft,
          snapshot.images,
          picked,
          {
            fitted: markDone,
            failed: (file, cause) => {
              failed.push([file, cause]);
              markDone(file);
            },
          },
        );
        const current = latestDraft.current;
        if (
          current.draft !== snapshot.draft ||
          current.images !== snapshot.images
        ) {
          // Another conversation's draft is never given these pictures.
          if (latestChange.current !== onImagesChange) break;
          if (
            current.images !== snapshot.images ||
            fitted.some(
              ({ data }) =>
                data.length > promptImageBudget(current.draft, fitted.length),
            )
          )
            continue;
        }
        const changed =
          fitted.length !== snapshot.images.length ||
          fitted.some((image, index) => image !== snapshot.images[index]);
        if (onImagesChange === undefined && changed) {
          refuse(
            "This composer cannot replace its attached images. Remove an image or shorten the message.",
          );
          return false;
        }
        for (const [file, cause] of failed)
          refuseImages(cause, picked.length > 1 ? file.name : undefined);
        if (changed) {
          onImagesChange?.(fitted);
          // The next pick in line starts from these, rendered yet or not.
          latestDraft.current = { draft: current.draft, images: fitted };
        }
        return failed.length === 0;
      }
      refuse("The draft changed while resizing images. Attach them again.");
      return false;
    } catch (cause) {
      refuseImages(cause);
      return false;
    }
  };
  // One fit at a time: a second pick waits its turn and is never dropped.
  const prepareImages = (picked: readonly File[] = []) => {
    setPicks((rows) => [
      ...rows,
      ...picked.map((file) => ({ file, done: false, owner: onImagesChange })),
    ]);
    const next =
      fitting.current === 0
        ? fitDraftImages(picked)
        : fitQueue.current.then(() => fitDraftImages(picked));
    fitting.current += 1;
    fitQueue.current = next;
    void next.finally(() => {
      fitting.current -= 1;
      setPicks((rows) => rows.filter((row) => !picked.includes(row.file)));
    });
    return next;
  };
  const files = attachments?.files ?? noFiles;
  // Pictures the Agent reads ride in the message; every other file is saved on
  // its Computer, where the host offers that.
  const take = (picked: readonly File[]) => {
    const pictures =
      onImagesChange === undefined && attachments !== undefined
        ? []
        : picked.filter(({ type }) => attachableImages.includes(type));
    const others =
      attachments === undefined
        ? []
        : picked.filter((file) => !pictures.includes(file));
    if (pictures.length > 0) void prepareImages(pictures);
    if (others.length > 0) attachments?.onAttach(others);
    return pictures.length + others.length > 0;
  };
  // Pasted and dropped files take the Attach key's path, checks and limits.
  // Anything else, such as text, keeps the browser's own behaviour.
  const takeFiles = (
    event: ClipboardEvent | DragEvent,
    transfer: DataTransfer,
  ) => {
    if (take(Array.from(transfer.files))) event.preventDefault();
  };
  const imageDrop = {
    onPaste: (event: ClipboardEvent) => {
      takeFiles(event, event.clipboardData);
    },
    onDrop: (event: DragEvent) => {
      takeFiles(event, event.dataTransfer);
    },
    // A page must accept the drag, or the browser opens the file instead.
    onDragOver: (event: DragEvent) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
  };
  const recallBusy = queuedRecall?.recallState.kind === "recalling";
  // One key in one place: Send when idle, Stop while the Agent works.
  // Enter still queues a typed follow-up during a run.
  // One key says what Enter does: Send when idle; while the Agent works,
  // Stop over an empty draft and Queue once there is a draft to queue.
  const sendState = composerSendState({
    draft,
    hasAttachments:
      images.length > 0 || files.length > 0 || preparing.length > 0,
    busy,
    queueWhileBusy: true,
    blocked: recallBusy,
  });
  const uploading = files.some(
    ({ state }) => state === "uploading" || state === "starting",
  );
  const withImages = (send: () => void) => {
    if (fitting.current > 0) {
      refuse("Not sent yet: pictures are still being prepared.");
      return;
    }
    // A message never leaves without a file the person can see on it.
    const failed = files.find(({ state }) => state === "failed");
    if (failed !== undefined) {
      refuse(
        `Not sent: ${failed.name} was not attached. Remove it or attach it again.`,
      );
      return;
    }
    if (uploading) {
      refuse("Not sent yet: a file is still uploading.");
      return;
    }
    if (images.length === 0) send();
    else
      void prepareImages().then((ready) => {
        if (ready) send();
      });
  };
  const sendFromComposer = (delivery: PromptDelivery) => {
    withImages(() => {
      onSend(delivery);
    });
  };
  // Esc stops only a turn already running; queued work or a send still being
  // admitted is stopped by the explicit Stop key. A state this version does not
  // know may be a running turn.
  const escapeStops =
    status === "thinking" ||
    status === "streaming" ||
    status === "retrying" ||
    status === "unknown";
  const sendLabel = busy ? "Queue follow-up" : "Send message";
  const sendAction = (
    <SendAction
      aria-label={sendLabel}
      className="composer-send-key"
      disabled={
        (sendState === "ready" && (uploading || preparing.length > 0)) ||
        (sendState === "busy" && (recallBusy || status === "cancelling"))
      }
      onClick={() => {
        sendFromComposer(busy ? "followUp" : "steer");
      }}
      onStop={onAbort}
      state={sendState}
      stopLabel="Stop current turn"
      title={
        sendState === "busy"
          ? "Stop the current turn. Queued messages keep running in order."
          : preparing.length > 0
            ? "Waiting for pictures"
            : uploading
              ? "Waiting for files to upload"
              : sendLabel
      }
      // While a card waits, its Send is the primary key; the field's arrow
      // is primary only once there is a draft to send.
      tone={
        actionVariant === "primary" &&
        (takeover === undefined || sendState === "ready")
          ? "primary"
          : "neutral"
      }
    />
  );
  const attachLabel =
    attachments === undefined ? "Attach images" : "Attach files";
  const attach =
    onImagesChange === undefined && attachments === undefined ? null : (
      <>
        <input
          // With files offered there is no filter, so a phone shows Files too.
          {...(attachments === undefined
            ? { accept: attachableImages.join(",") }
            : {})}
          aria-label={
            attachments === undefined
              ? "Choose images to attach"
              : "Choose files to attach"
          }
          hidden
          multiple
          onChange={(event) => {
            const picked = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            take(picked);
          }}
          ref={fileInput}
          type="file"
        />
        <KeycapButton
          aria-label={attachLabel}
          className="composer-attach-key"
          icon={<Plus />}
          label={null}
          onClick={() => fileInput.current?.click()}
          title={attachLabel}
        />
      </>
    );
  // Visitors see only the field and the send key, never internal readouts.
  const footerProps: ComposerFooterProps = { status, viewState, waitingOnYou };
  footerProps.statusChips = statusChips;
  if (model) footerProps.model = model;
  if (usage) footerProps.usage = usage;
  if (context) footerProps.context = context;
  const row = useComposerRow({
    ...footerProps,
    showFooter,
    slash,
    attach,
    send: sendAction,
  });

  return (
    <div
      className="chat-composer not-prose flex-shrink-0"
      data-decision={takeover !== undefined || undefined}
      onKeyDownCapture={(event) => {
        if (event.target !== textareaRef.current) return;
        // A key held on a card that has left must not send the message.
        const heldEnter =
          event.key === "Enter" && event.repeat && !event.shiftKey;
        const toCard =
          event.key === "Tab" &&
          event.shiftKey &&
          focusApprovalCard(dock.current);
        if (!heldEnter && !toCard) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      ref={dock}
    >
      {slash?.interactions.notice === undefined ? null : (
        <div
          className="parakeet-command-notice px-3 py-1.5 text-xs"
          data-tone={slash.interactions.notice.tone}
          role={slash.interactions.notice.tone === "error" ? "alert" : "status"}
        >
          {slash.interactions.notice.message}
        </div>
      )}
      <div aria-live="polite" className="sr-only">
        {takeover === undefined || slash === undefined
          ? ""
          : `Agent question ${String(slash.awaiting.position)} of ${String(slash.awaiting.total)} needs your answer`}
      </div>
      <div aria-live="polite" className="sr-only">
        {announced.current?.text ?? ""}
      </div>
      <div aria-live="polite" className="sr-only" data-busy-announcement>
        {busyAnnouncement(
          agentIsBusy(status, viewState),
          slash?.interactions.work ?? [],
        )}
      </div>
      {/* Above the question, so it never moves under a hand. */}
      <WorkCards work={slash?.interactions.work ?? []} />
      {approval === undefined ? null : (
        <ApprovalCard
          key={approval.key}
          card={approval}
          position={approvals.position}
          total={approvals.cards.length}
          onMove={slash?.store.approvals.move}
          onLeave={() => {
            const field =
              textareaRef.current ??
              dock.current?.querySelector<HTMLElement>('[role="listbox"]');
            field?.focus();
          }}
        />
      )}
      {takeover === undefined || slash === undefined ? null : (
        <DecisionComposer
          item={takeover}
          key={takeover.key}
          position={slash.awaiting.position}
          total={slash.awaiting.total}
          onLater={() => {
            slash.store.awaiting.later(takeover.key);
          }}
          takeFocus={takesFocus.current}
          onRefusal={refuse}
        />
      )}
      <ComposerShell
        aria-label="Message composer"
        action={
          row === undefined ? (
            // A visitor has no footer row: the dot stands beside Send.
            <>
              <ComposerBusy
                running={agentIsBusy(status, viewState)}
                work={[]}
              />
              {sendAction}
            </>
          ) : undefined
        }
        menu={
          slash === undefined ? undefined : (
            <SlashMenu slash={slash} listId={slashListId} />
          )
        }
        attachments={
          images.length > 0 || files.length > 0 || preparing.length > 0 ? (
            <>
              {preparing.length > 0 ? (
                <PreparingPictures pictures={preparing} />
              ) : null}
              {images.length > 0 ? (
                <ComposerAttachments
                  images={images}
                  onRemove={
                    onImagesChange === undefined
                      ? undefined
                      : (index) => {
                          onImagesChange(
                            images.filter((_image, at) => at !== index),
                          );
                        }
                  }
                />
              ) : null}
              {attachments === undefined || files.length === 0 ? null : (
                <ComposerFiles files={files} onRemove={attachments.onRemove} />
              )}
            </>
          ) : undefined
        }
        input={
          <>
            <div
              {...(onImagesChange === undefined && attachments === undefined
                ? {}
                : imageDrop)}
            >
              <HostComposerTextarea
                queuedRecall={queuedRecall}
                hasFiles={files.length > 0 || preparing.length > 0}
                placeholder={placeholder}
                onChange={onChange}
                onAbort={escapeStops ? onAbort : undefined}
                onSend={() => {
                  sendFromComposer(busy ? "followUp" : "steer");
                }}
                onSendNow={
                  onSendNow === undefined
                    ? undefined
                    : () => {
                        withImages(onSendNow);
                      }
                }
                slash={slash}
                slashListId={slashListId}
                textareaId={textareaId}
                textareaRef={textareaRef}
                value={draft}
              />
            </div>
          </>
        }
        row={row}
      />
      {imageNotice === undefined ? null : (
        <p className="px-3 pt-1 text-xs text-base-content/70" role="status">
          {imageNotice}
        </p>
      )}
      {slash === undefined ? null : (
        <p className="sr-only" id={`${textareaId}-guidance`}>
          {formatHints(slash.hints)}
        </p>
      )}
    </div>
  );
});
