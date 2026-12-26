import { Status } from "@fungi.computer/caps/components/status";

import type { ParakeetWork } from "../commands/interactions.js";

/**
 * The footer's one sign that the Agent is busy, with a running turn or with
 * approved work: a moving dot. The cards above name the work.
 */
export function ComposerBusy({
  running,
  work,
}: Readonly<{ running: boolean; work: readonly ParakeetWork[] }>) {
  if (!running && work.every(({ ended }) => ended !== undefined)) return null;
  return (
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
