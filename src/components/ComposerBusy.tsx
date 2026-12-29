import type { ReactNode } from "react";

import { Status } from "@fungi.computer/caps/components/status";
import { useShowAfter } from "@fungi.computer/caps/lib/show-after";

import type { ParakeetWork } from "../commands/interactions.js";

/** A state shorter than this shows no sign, and a shown sign stays this long. */
const quietMs = 400;

/** Whether a sign for `active` is on screen: never for a flash. */
export function useQuietSign(active: boolean, delayMs = quietMs): boolean {
  return useShowAfter(active, { delayMs, minMs: quietMs });
}

/**
 * The footer's one dot, beside Send. `attention` (a failure, or a wait on the
 * person) takes it; otherwise it is the sign that the Agent is busy, with a
 * running turn or with approved work, which the cards above name. Its place is
 * always there, so nothing moves when a dot comes, goes or changes.
 */
export function ComposerBusy({
  running,
  work,
  attention,
}: Readonly<{
  running: boolean;
  work: readonly ParakeetWork[];
  attention?: ReactNode;
}>) {
  const shown = useQuietSign(
    running || work.some(({ ended }) => ended === undefined),
  );
  return (
    <span className="parakeet-composer-busy-slot">
      {attention ??
        (shown ? (
          <span className="parakeet-composer-busy" title="Agent is busy">
            {/* The composer's live region says this in words. */}
            <Status
              aria-hidden="true"
              glyph="dot"
              motion="bounce"
              size="compact"
              tone="info"
            />
          </span>
        ) : null)}
    </span>
  );
}

/** The same, and how approved work ended, for people who do not see it. */
export function busyAnnouncement(
  running: boolean,
  work: readonly ParakeetWork[],
): string {
  const [first] = work;
  if (first === undefined) return running ? "Agent is busy" : "";
  return first.ended === undefined
    ? `Approved work running: ${first.name}`
    : `${first.name}: ${first.ended.words}`;
}
