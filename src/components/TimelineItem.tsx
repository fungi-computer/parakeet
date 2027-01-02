import {
  describeCreditRefusal,
  creditRefusalTitle,
  isCreditCause,
} from "@fungi.computer/agar/failure";
import { Sigil } from "@fungi.computer/sigils";
import { Button } from "@fungi.computer/caps/components/button";
import { memo, useContext, type ReactNode } from "react";

import {
  disclosureOpen,
  initialToolDisclosure,
  type ToolDisclosureState,
} from "../core/tool-groups.js";
import { assistantMessageVisible } from "../core/assistant-visibility.js";
import { formatTokenCount } from "../core/format-context.js";
import { unsentSentence } from "../core/stop-cause.js";
import type {
  TimelineItem as TimelineRow,
  ToolItem,
  UserMessageItem,
} from "../store/types.js";
import { SetupNotice } from "@fungi.computer/caps/blocks/setup-notice";
import { FailureLine } from "@fungi.computer/caps/components/failure-line";
import {
  goOnOnceConnected,
  ParakeetHostFactsContext,
  plainModelFailure,
} from "../host-facts.js";
import { chatFileSize, splitChatFileLines } from "../core/chat-files.js";
import { Paperclip } from "lucide-react";
import { ChatMessage, PendingMessageStatus } from "./ChatMessage.js";
import { ToolGroup, type ToggleToolDisclosure } from "./ToolGroup.js";

const ignoreToggle: ToggleToolDisclosure = () => undefined;

const compactionNoticeLabel = {
  nothing_to_compact: "nothing to compact",
  failed: "compaction failed",
  stale: "compaction skipped: the context moved on",
  insufficient: "compaction skipped: the summary would not fit",
} as const;

export const TimelineItem = memo(function TimelineItem({
  item,
  onDismissFailed,
  onRetry,
  onCancelQueued,
  cancellingQueued = false,
  onSendNow,
  renderToolActions,
  claimsToolMedia,
  renderAssistantAttachment,
  renderUserAttachment,
  formatAssistantText,
  toolDisclosure = initialToolDisclosure,
  onToggleTool = ignoreToggle,
}: Readonly<{
  item: TimelineRow;
  onDismissFailed?: ((requestId: string) => void) | undefined;
  /** Run the failed prompt again; given only to the row the failure belongs to. */
  onRetry?: (() => void) | undefined;
  onCancelQueued?: ((commandId: string) => void) | undefined;
  cancellingQueued?: boolean | undefined;
  onSendNow?: ((commandId: string) => void) | undefined;
  renderToolActions?: ((item: ToolItem) => ReactNode) | undefined;
  claimsToolMedia?: ((item: ToolItem) => boolean) | undefined;
  renderAssistantAttachment?: ((text: string) => ReactNode) | undefined;
  renderUserAttachment?: ((item: UserMessageItem) => ReactNode) | undefined;
  formatAssistantText?: ((text: string) => string) | undefined;
  /** View-only open state for tool groups and calls. */
  toolDisclosure?: ToolDisclosureState | undefined;
  /** Flip one tool group or call. */
  onToggleTool?: ToggleToolDisclosure | undefined;
}>) {
  const facts = useContext(ParakeetHostFactsContext);
  switch (item.kind) {
    case "user_message": {
      const pending = item.status === "pending" || item.status === "queued";
      // Held on this device while the service is out: no owner command yet.
      const offline = item.status === "queued" && item.commandId === undefined;
      const requestId = item.requestId;
      const commandId = item.commandId;
      const actions =
        item.status === "queued" &&
        commandId !== undefined &&
        onCancelQueued !== undefined ? (
          <div className="flex shrink-0 items-center gap-xs">
            {item.sendNow === undefined ||
            item.sendNow === "sent" ||
            onSendNow === undefined ? null : (
              <Button
                aria-label="Send queued message now"
                size="sm"
                variant="ghost"
                onClick={() => {
                  onSendNow(commandId);
                }}
              >
                Send now
              </Button>
            )}
            <Button
              aria-label="Cancel queued message"
              disabled={cancellingQueued}
              size="sm"
              variant="ghost"
              onClick={() => {
                onCancelQueued(commandId);
              }}
            >
              Cancel
            </Button>
          </div>
        ) : null;
      const dismissAction =
        requestId === undefined || onDismissFailed === undefined ? null : (
          <Button
            aria-label="Dismiss failed prompt"
            variant="outline"
            size="xs"
            onClick={() => {
              onDismissFailed(requestId);
            }}
            type="button"
          >
            Dismiss
          </Button>
        );
      const failed =
        item.status === "failed" ? (
          <div
            className="flex items-center gap-2 px-3 text-xs text-error"
            role="alert"
          >
            <span>
              {unsentSentence(
                item.author?.kind === "agent"
                  ? "That Agent message"
                  : "Your message",
                item.error,
              )}
            </span>
            {onRetry === undefined ? null : (
              <Button
                aria-label="Retry prompt"
                variant="outline"
                size="xs"
                onClick={onRetry}
                type="button"
              >
                Retry
              </Button>
            )}
            {dismissAction}
          </div>
        ) : null;
      if (item.author?.kind === "agent") {
        const open = disclosureOpen(toolDisclosure, item.id, false);
        return (
          <>
            {/* Another Agent's message: a compact block, like a tool result,
                collapsed to one line until the reader opens it. */}
            <div
              className="px-3 text-xs"
              data-agent-message={item.author.id}
              data-author={item.author.id}
            >
              <PendingMessageStatus
                waits={item.waits ?? false}
                offline={offline}
                sendNow={item.sendNow}
                readAfterCommand={item.readAfterCommand}
                actions={actions}
              />
              <button
                aria-expanded={open}
                className={`text-dim flex w-full min-w-0 items-center gap-sm text-left pointer-coarse:min-h-(--caps-touch-target) ${item.status === "confirmed" ? "" : "opacity-60"}`}
                onClick={() => {
                  onToggleTool(item.id, false);
                }}
                type="button"
              >
                <span className="flex shrink-0">
                  <Sigil name="agent" size={16} />
                </span>
                <span className="shrink-0">{item.author.name}</span>
                {open ? null : (
                  <span className="min-w-0 truncate">· {item.text}</span>
                )}
              </button>
              {open ? (
                <div className="whitespace-pre-wrap break-words pl-3">
                  {item.text}
                </div>
              ) : null}
            </div>
            {failed}
          </>
        );
      }
      if (item.outcome === "own")
        return (
          <div data-question-outcome>
            <ChatMessage pending={false} speaker="user">
              {item.text}
            </ChatMessage>
          </div>
        );
      // What happened, not something the person said: a quiet system line.
      if (item.outcome === "system")
        return (
          <div className="px-3 text-sm text-dim" data-question-outcome>
            {item.text}
          </div>
        );
      const sent = splitChatFileLines(item.text, item.pictures);
      return (
        <>
          {item.author ? (
            <div className="px-3 text-xs text-dim" data-author={item.author.id}>
              {item.author.name}
            </div>
          ) : null}
          {/* Awaiting admission and owner-queued prompts share the same fade. */}
          <ChatMessage
            pending={pending}
            waits={item.waits}
            offline={offline}
            sendNow={item.sendNow}
            readAfterCommand={item.readAfterCommand}
            actions={actions}
            speaker="user"
            attachments={
              sent.files.length === 0 ? undefined : (
                <SentFiles files={sent.files} />
              )
            }
          >
            {sent.body}
          </ChatMessage>
          {renderUserAttachment?.(item)}
          {failed}
        </>
      );
    }
    case "assistant_message": {
      if (!assistantMessageVisible(item)) return null;
      const modelFailure = item.isError
        ? plainModelFailure(item.modelFailure, item.text)
        : undefined;
      if (modelFailure !== undefined) {
        const { connectModel } = facts;
        // One line per run of identical failures, never the raw code.
        // With no model connected the card below already owns the fix.
        if (
          (modelFailure.unreachable || modelFailure.setup) &&
          facts.modelSetup?.state === "missing"
        )
          return null;
        // A run that needed a model nobody connected: the fix is setup, and Retry would loop.
        if (modelFailure.setup && facts.modelSetup !== undefined)
          return (
            <SetupNotice
              cause="The run could not start because no model is connected."
              fix={
                connectModel === undefined
                  ? facts.modelSetup.fix
                  : {
                      label: facts.modelSetup.fix.label,
                      onSelect: () => {
                        void goOnOnceConnected(connectModel, onRetry);
                      },
                    }
              }
              need="Connect a model"
              variant="inline"
            />
          );
        // The cause is the whole message: one line and its fixes, no details.
        if (modelFailure.needsCredit) {
          const { chooseModel } = facts;
          const { cheaper } = modelFailure;
          const credit = describeCreditRefusal({
            subject: "answer",
            cause: modelFailure.message,
            facts: facts.creditNotice ?? {
              canAddCredit: facts.addCredit !== undefined,
            },
          });
          const generic = describeCreditRefusal().message;
          // isCreditCause's broad string predicate must not narrow the other
          // factual messages to never when this display decision is false.
          const common: boolean =
            modelFailure.message === creditRefusalTitle + "." ||
            modelFailure.message === generic ||
            isCreditCause(modelFailure.message);
          // A minimum reservation or an interrupted answer is not a price. Keep
          // that factual explanation beside, never in place of, known balance.
          const message = common
            ? credit.message
            : modelFailure.message +
              (facts.creditNotice?.availableUsd === undefined
                ? ""
                : " " + credit.message);
          return (
            <div
              className="flex flex-wrap items-center gap-2 px-3"
              data-failure={item.id}
            >
              <div className="w-full font-medium">
                <FailureLine size="xs" message={credit.title} />
              </div>
              <p className="w-full whitespace-normal text-xs text-muted-foreground">
                {message}
              </p>
              {credit.payerMessage === undefined ? null : (
                <p className="w-full whitespace-normal text-xs text-muted-foreground">
                  {credit.payerMessage}
                </p>
              )}
              {facts.addCredit === undefined ||
              credit.action !== "billing" ? null : (
                <Button size="xs" variant="outline" onClick={facts.addCredit}>
                  Add credit
                </Button>
              )}
              {connectModel === undefined ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void goOnOnceConnected(connectModel, onRetry);
                  }}
                >
                  Connect a model
                </Button>
              )}
              {facts.modelSetup?.state !== "ready" ||
              onRetry === undefined ? null : (
                <Button size="xs" variant="outline" onClick={onRetry}>
                  Try again
                </Button>
              )}
              {cheaper === undefined ||
              chooseModel === undefined ||
              onRetry === undefined ? null : (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const { providerId, modelId } = cheaper;
                    // The host says when the choice failed; then nothing is sent.
                    void chooseModel({ providerId, modelId }).then(
                      onRetry,
                      () => undefined,
                    );
                  }}
                >
                  Use {cheaper.name}
                </Button>
              )}
            </div>
          );
        }
        const tries = item.repeatCount ?? 1;
        return (
          <div className="px-3" data-failure={item.id}>
            <FailureLine
              size="xs"
              message={
                tries > 1
                  ? `${modelFailure.message} · ${String(tries)} tries`
                  : modelFailure.message
              }
              {...(modelFailure.chooseModel
                ? facts.modelSetup === undefined
                  ? {}
                  : {
                      onRetry: facts.modelSetup.fix.onSelect,
                      retryLabel: "Choose model",
                      retryAriaLabel: "Choose model",
                    }
                : onRetry === undefined ||
                    modelFailure.setup ||
                    modelFailure.usageLimit
                  ? {}
                  : { onRetry, retryAriaLabel: "Retry prompt" })}
            />
            <div
              className="text-xs text-dim"
              {...(item.providerError === undefined
                ? {}
                : { "data-provider-error": item.id })}
            >
              <details>
                <summary>Details</summary>
                <div>{modelFailure.detail}</div>
                {item.providerError === undefined ? null : (
                  <pre className="whitespace-pre-wrap">
                    {item.providerError}
                  </pre>
                )}
              </details>
            </div>
          </div>
        );
      }
      return (
        <>
          {item.author ? (
            <div className="px-3 text-xs text-dim" data-author={item.author.id}>
              {item.author.name}
            </div>
          ) : null}
          <ChatMessage
            isError={item.isError === true}
            pending={item.pending}
            speaker="agent"
            {...(item.thinking ? { thinking: item.thinking } : {})}
          >
            {formatAssistantText?.(item.text) ?? item.text}
          </ChatMessage>
          {item.errorDetail ? (
            <p className="px-3 text-dim">{item.errorDetail}</p>
          ) : null}
          {item.isError && item.providerError !== undefined ? (
            <div className="px-3 text-error" data-provider-error={item.id}>
              <details>
                <summary>Provider details (latest response)</summary>
                <pre className="whitespace-pre-wrap">{item.providerError}</pre>
              </details>
            </div>
          ) : null}
          {!item.pending && !item.isError
            ? renderAssistantAttachment?.(item.text)
            : null}
        </>
      );
    }
    case "tool_group":
      return (
        <ToolGroup
          disclosure={toolDisclosure}
          group={item}
          onToggle={onToggleTool}
          renderToolActions={renderToolActions}
          claimsToolMedia={claimsToolMedia}
        />
      );
    case "compaction_divider":
      return (
        <div className="divider text-dim my-2 text-xs" role="separator">
          {item.tokensBefore === null
            ? "compacted"
            : item.tokensAfter === null
              ? "compacted · the agent’s memory starts below"
              : `compacted ${formatTokenCount(item.tokensBefore)} → ${formatTokenCount(item.tokensAfter)}`}
        </div>
      );
    case "compaction_notice":
      return (
        <div
          className={`px-3 text-xs ${item.result === "failed" ? "text-error" : "text-dim"}`}
          role="status"
        >
          · {compactionNoticeLabel[item.result]}
          {item.diagnostic === null ? "" : `: ${item.diagnostic}`}
        </div>
      );
  }
});

/** A sent message's files: each by name and size, never where it is. */
function SentFiles({
  files,
}: Readonly<{ files: ReturnType<typeof splitChatFileLines>["files"] }>) {
  return (
    <ul aria-label="Attached files" className="sent-files">
      {files.map((file, index) => (
        <li key={`${String(index)}:${file.name}`}>
          <Paperclip aria-hidden="true" />
          <span className="sent-file-name" title={file.name}>
            {file.name}
          </span>
          <span className="sent-file-size">{chatFileSize(file.size)}</span>
        </li>
      ))}
    </ul>
  );
}
