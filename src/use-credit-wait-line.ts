import { useEffect, useState } from "react";
import type { ParakeetSessionViewState } from "./conversation.js";
import { creditWaitLine, longCreditWaitMs } from "./core/session-view-state.js";

/** The line for a wait for credit; it says how long that can take once it is long. */
export function useCreditWaitLine(
  state: ParakeetSessionViewState,
): string | undefined {
  const [now, setNow] = useState(() => Date.now());
  const since = state.kind === "retrying" ? state.creditWait?.since : undefined;
  useEffect(() => {
    if (since === undefined) return;
    setNow(Date.now());
    // The timer decides that the wait is long: the clock can lag behind it.
    const longAt = since + longCreditWaitMs;
    const timer = setTimeout(
      () => {
        setNow(Math.max(longAt, Date.now()));
      },
      Math.max(0, longAt - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [since]);
  return creditWaitLine(state, now);
}
