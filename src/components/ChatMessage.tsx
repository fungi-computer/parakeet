import { hasVisibleReasoning } from "../core/assistant-visibility.js";
import { waitingMessageStatus } from "../core/build-timeline.js";
import { useQuietSign } from "./ComposerBusy.js";
import { MarkdownRenderer } from "./MarkdownRenderer.js";
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { UserMessageItem } from "../store/types.js";
import { ThinkingBlock } from "./ThinkingBlock.js";

/** A wait nothing explains says so only once it is this long. */
const lateMs = 1000;

export type WaitingLineProps = Readonly<{
  /** The message waits now; `late` for no reason worth saying at once. */
  waits: boolean | "late";
  /** Held on this device until the connection is back. */
  offline?: boolean | undefined;
  /** Whether the running Agent can read it, or was told to, before its turn. */
  sendNow?: UserMessageItem["sendNow"] | undefined;
  readAfterCommand?: UserMessageItem["readAfterCommand"] | undefined;
  /** What the person can do with it while it waits, on the same line. */
  actions?: ReactNode;
}>;

/** Once the wait is over, keeps what it last said instead of rendering anew. */
const WaitingLine = memo(
  function WaitingLine({
    offline,
    sendNow,
    readAfterCommand,
    actions,
  }: WaitingLineProps) {
    return (
      <>
        <div className="flex min-w-0 flex-1 items-center">
          <span className="max-w-full shrink-0" role="status">
            {waitingMessageStatus({ offline, sendNow, readAfterCommand })}
          </span>
          {sendNow === "newest" ? (
            <span className="min-w-0 truncate whitespace-pre pointer-coarse:hidden">
              {" · Ctrl+Enter sends now · Up to edit"}
            </span>
          ) : null}
        </div>
        {actions}
      </>
    );
  },
  (_, next) => !next.waits,
);

/**
 * What a waiting message waits for, shared by full and compact transcript
 * rows. Its words show only once the wait is long enough to read, and then
 * stay long enough to read, also when the wait ends first. A line there from
 * the message's first frame has its place from then; a later one takes room
 * only with its words. The thread holds the room it leaves.
 */
export function PendingMessageStatus(props: WaitingLineProps) {
  const { waits } = props;
  const shown = useQuietSign(
    waits !== false,
    waits === "late" ? lateMs : undefined,
  );
  const [fromStart] = useState(waits === true);
  const line = useRef<HTMLDivElement>(null);
  // Kept past its wait, the line is only read: its keys have nothing to act on.
  useLayoutEffect(() => {
    line.current?.toggleAttribute("inert", !waits);
  }, [waits]);
  if (!shown && !(fromStart && waits !== false)) return null;
  return (
    <div
      ref={line}
      className={`flex min-h-8 items-center gap-sm text-xs text-dim transition-opacity motion-reduce:transition-none pointer-coarse:min-h-(--caps-touch-target) ${shown ? "" : "invisible opacity-0"}`}
      data-waiting={shown ? "shown" : "quiet"}
    >
      <WaitingLine {...props} />
    </div>
  );
}

export function ChatMessage({
  children,
  isError,
  pending,
  waits,
  offline,
  sendNow,
  readAfterCommand,
  actions,
  speaker,
  attachments,
  thinking,
  markdownPolicy,
}: Readonly<{
  children: string;
  isError?: boolean;
  pending?: boolean;
  /** The message waits for something else, and says so on a line of its own. */
  waits?: boolean | "late" | undefined;
  offline?: boolean;
  sendNow?: UserMessageItem["sendNow"] | undefined;
  readAfterCommand?: UserMessageItem["readAfterCommand"] | undefined;
  actions?: ReactNode;
  speaker: "agent" | "user";
  /** Files that went with a person's message. */
  attachments?: ReactNode;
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
        {attachments}
        <PendingMessageStatus
          waits={waits ?? false}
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
