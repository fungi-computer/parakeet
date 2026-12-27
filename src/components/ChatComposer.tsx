import type { ModelPreference } from "@fungi.computer/session-wire/model-preference";
import {
  brainNames,
  type BrainLevel,
} from "@fungi.computer/shiitake/model-list";
import { turnIsRunning, waitsForCredit } from "../core/session-view-state.js";
import {
  fitPromptImages,
  PromptImageError,
  promptImageNotice,
} from "../core/prompt-image-fit.js";
import { reportFailure } from "../lib/failure.js";
import { formatTokens } from "../core/format-tokens.js";
import { composerModelName } from "../core/composer-model-name.js";
import { formatContextUsage } from "../core/format-context.js";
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
import { Plus, SlidersHorizontal, X } from "lucide-react";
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
import { cardKeysDelay } from "../core/awaiting-answer.js";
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
};

const noImages = [] as const;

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
}: {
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
        !window.matchMedia("(pointer: coarse)").matches
      ) {
        event.preventDefault();
        if (
          latestValue.current.trim() !== "" ||
          (queuedRecall?.images?.length ?? 0) > 0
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
  const running = turnIsRunning(viewState.kind);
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
              className="min-w-[6.5rem]"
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
      <>
        {needsAttention ? (
          <Status
            className="parakeet-composer-status"
            label={<span className="composer-attention-label">{label}</span>}
            title={label}
            tone={tone}
          />
        ) : null}
        <ComposerBusy running={running} work={work} />
      </>
    ),
    readout:
      usageText === undefined ? undefined : (
        <span title="Tokens · cost">{usageText}</span>
      ),
  };
}

/** The picture types the Agent reads. */
const attachableImages = ["image/png", "image/jpeg", "image/gif", "image/webp"];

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
  // A card replaces the field, except while the person is in it: for the first
  // second the field stays below the card and keeps the keys, and it stays for
  // good once something is typed. Asking to answer gives them over at once.
  const requests = slash?.interactions.awaiting.requests ?? 0;
  const seenRequests = useRef(requests);
  const seenTakeover = useRef<string | undefined>(undefined);
  const hadFocus = useRef(false);
  const takesFocus = useRef(false);
  const [arrival, setArrival] = useState({ keepsField: false, typed: false });
  let field = arrival;
  const asked = takeoverKey !== undefined && seenRequests.current !== requests;
  if (seenTakeover.current !== takeoverKey || asked) {
    if (takeoverKey !== undefined) seenRequests.current = requests;
    seenTakeover.current = takeoverKey;
    const inField = document.activeElement === textareaRef.current;
    const nowhere =
      document.activeElement === null ||
      document.activeElement === document.body;
    // A card takes focus from the field it replaces, never from another control.
    takesFocus.current = takeoverKey !== undefined && (inField || nowhere);
    field = {
      keepsField: takeoverKey !== undefined && inField && !asked,
      typed: false,
    };
    if (takeoverKey !== undefined) hadFocus.current = inField;
  }
  if (field.keepsField && !field.typed && draft !== "")
    field = { ...field, typed: true };
  if (field !== arrival) setArrival(field);
  const waits = field.keepsField && !field.typed;
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => {
      // Focus moves only from the field, not from where the person went since.
      if (document.activeElement !== textareaRef.current)
        takesFocus.current = false;
      setArrival({ keepsField: false, typed: false });
    }, cardKeysDelay);
    return () => {
      clearTimeout(timer);
    };
  }, [waits, takeoverKey, textareaRef]);
  const restoreFocus = hadFocus.current;
  useEffect(() => {
    if (takeoverKey === undefined && restoreFocus) textareaRef.current?.focus();
  }, [takeoverKey, restoreFocus, textareaRef]);
  const images = queuedRecall?.images ?? noImages;
  const imageNotice = promptImageNotice(images);
  const fitting = useRef(false);
  const latestDraft = useRef({ draft, images });
  latestDraft.current = { draft, images };
  const prepareImages = async (picked: readonly File[] = []) => {
    if (fitting.current) return false;
    fitting.current = true;
    const snapshot = latestDraft.current;
    try {
      const fitted = await fitPromptImages(
        snapshot.draft,
        snapshot.images,
        picked,
      );
      if (
        latestDraft.current.draft !== snapshot.draft ||
        latestDraft.current.images !== snapshot.images
      ) {
        refuse("The draft changed while resizing images. Try again.");
        return false;
      }
      if (
        onImagesChange === undefined &&
        fitted.some((image, index) => image !== snapshot.images[index])
      ) {
        refuse(
          "This composer cannot replace its attached images. Remove an image or shorten the message.",
        );
        return false;
      }
      onImagesChange?.(fitted);
      return true;
    } catch (cause) {
      reportFailure(
        cause instanceof PromptImageError
          ? `fit prompt images (${cause.code})`
          : "fit prompt images",
        cause,
      );
      refuse(
        cause instanceof Error
          ? cause.message
          : "The browser could not resize the attached image.",
      );
      return false;
    } finally {
      fitting.current = false;
    }
  };
  // Pasted and dropped pictures take the Attach key's path, checks and limits.
  // Anything else, such as text, keeps the browser's own behaviour.
  const takeImages = (
    event: ClipboardEvent | DragEvent,
    transfer: DataTransfer,
  ) => {
    const picked = Array.from(transfer.files).filter(({ type }) =>
      attachableImages.includes(type),
    );
    if (picked.length === 0) return;
    event.preventDefault();
    void prepareImages(picked);
  };
  const imageDrop = {
    onPaste: (event: ClipboardEvent) => {
      takeImages(event, event.clipboardData);
    },
    onDrop: (event: DragEvent) => {
      takeImages(event, event.dataTransfer);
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
    hasAttachments: images.length > 0,
    busy,
    queueWhileBusy: true,
    blocked: recallBusy,
  });
  const withImages = (send: () => void) => {
    if (fitting.current) return;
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
      disabled={sendState === "busy" && (recallBusy || status === "cancelling")}
      onClick={() => {
        sendFromComposer(busy ? "followUp" : "steer");
      }}
      onStop={onAbort}
      state={sendState}
      stopLabel="Stop current turn"
      title={
        sendState === "busy"
          ? "Stop the current turn. Queued messages keep running in order."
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
  const attach =
    onImagesChange === undefined ? null : (
      <>
        <input
          accept={attachableImages.join(",")}
          aria-label="Choose images to attach"
          hidden
          multiple
          onChange={(event) => {
            const picked = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (picked.length > 0) void prepareImages(picked);
          }}
          ref={fileInput}
          type="file"
        />
        <KeycapButton
          aria-label="Attach images"
          className="composer-attach-key"
          icon={<Plus />}
          label={null}
          onClick={() => fileInput.current?.click()}
          title="Attach images"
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
          turnIsRunning(viewState.kind),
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
          takeFocus={takesFocus.current && !field.keepsField}
          onRefusal={refuse}
        />
      )}
      {takeover !== undefined &&
      slash !== undefined &&
      !field.keepsField ? null : (
        <ComposerShell
          aria-label="Message composer"
          action={
            row === undefined ? (
              // A visitor has no footer row: the dot stands beside Send.
              <>
                <ComposerBusy
                  running={turnIsRunning(viewState.kind)}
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
            images.length > 0 ? (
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
            ) : undefined
          }
          input={
            <>
              <div {...(onImagesChange === undefined ? {} : imageDrop)}>
                <HostComposerTextarea
                  queuedRecall={queuedRecall}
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
      )}
      {takeover !== undefined || imageNotice === undefined ? null : (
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
