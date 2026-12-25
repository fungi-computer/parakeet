import { hasVisibleReasoning } from "../core/assistant-visibility.js";
import { waitingMessageStatus } from "../core/build-timeline.js";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import type { ReactNode } from "react";
import type { UserMessageItem } from "../store/types.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

/** User-message admission state, shared by full and compact transcript rows. */
export function PendingMessageStatus({
  pending,
  offline,
  sendNow,
  readAfterCommand,
  actions,
}: Readonly<{
  pending: boolean | undefined;
  /** Held on this device until the connection is back. */
  offline?: boolean | undefined;
  /** Whether the running Agent can read it, or was told to, before its turn. */
  sendNow?: UserMessageItem["sendNow"] | undefined;
  readAfterCommand?: UserMessageItem["readAfterCommand"] | undefined;
  /** What the person can do with it while it waits, on the same line. */
  actions?: ReactNode;
}>) {
  return pending ? (
    <div className="flex items-center gap-sm text-xs text-dim">
      <div className="min-w-0 flex-1 py-1">
        <span role="status">
          {waitingMessageStatus({ offline, sendNow, readAfterCommand })}
        </span>
        {sendNow === "newest" ? (
          <span className="pointer-coarse:hidden">
            {" · Ctrl+Enter sends it now · Up to edit"}
          </span>
        ) : null}
      </div>
      {actions}
    </div>
  ) : null;
}

export function ChatMessage({
  children,
  isError,
  pending,
  offline,
  sendNow,
  readAfterCommand,
  actions,
  speaker,
  thinking,
  markdownPolicy,
}: Readonly<{
  children: string;
  isError?: boolean;
  pending?: boolean;
  offline?: boolean;
  sendNow?: UserMessageItem["sendNow"] | undefined;
  readAfterCommand?: UserMessageItem["readAfterCommand"] | undefined;
  actions?: ReactNode;
  speaker: "agent" | "user";
  thinking?: string;
  markdownPolicy?: "session" | "visitor";
}>) {
  const content = (
    <MarkdownRenderer policy={markdownPolicy}>{children}</MarkdownRenderer>
  );
  if (speaker === "user") {
    return (
      <div
        className="px-3 py-2"
        data-pending={pending ? "true" : undefined}
        data-speaker="user"
        style={{
          background: "var(--stipe-surface)",
          borderLeft: "3px solid var(--color-primary)",
        }}
      >
        <div className="message-body text-base-content">{content}</div>
        <PendingMessageStatus
          pending={pending}
          offline={offline}
          sendNow={sendNow}
          readAfterCommand={readAfterCommand}
          actions={actions}
        />
      </div>
    );
  }
  const hasText = children.trim().length > 0;
  const hasThinking = hasVisibleReasoning(thinking);
  if (!hasText && !hasThinking) return null;
  return (
    <div data-speaker="agent" data-pending={pending ? "true" : undefined}>
      {hasThinking && thinking !== undefined ? (
        <ThinkingBlock thinking={thinking} />
      ) : null}
      {hasText ? (
        <div
          className={`px-3 py-2 ${isError ? "text-error" : "text-base-content"}`}
        >
          {content}
        </div>
      ) : null}
    </div>
  );
}
