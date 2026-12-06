import { hasVisibleReasoning } from "../core/assistant-visibility.js";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

/** User-message admission state, shared by full and compact transcript rows. */
export function PendingMessageStatus({
  pending,
  offline,
}: Readonly<{
  pending: boolean | undefined;
  /** Held on this device until the connection is back. */
  offline?: boolean | undefined;
}>) {
  return pending ? (
    <span className="block pt-1 text-xs text-dim" role="status">
      {offline === true ? "Reconnecting… sends when back" : "Waiting to send"}
    </span>
  ) : null;
}

export function ChatMessage({
  children,
  isError,
  pending,
  offline,
  speaker,
  thinking,
  markdownPolicy,
}: Readonly<{
  children: string;
  isError?: boolean;
  pending?: boolean;
  offline?: boolean;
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
        <PendingMessageStatus pending={pending} offline={offline} />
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
