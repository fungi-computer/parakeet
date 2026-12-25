// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useCreditWaitLine } from "../src/use-credit-wait-line.js";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

afterEach(() => {
  vi.useRealTimers();
});

function Line({ since }: Readonly<{ since: number }>) {
  return useCreditWaitLine({
    kind: "retrying",
    attempt: 1,
    maxAttempts: 3,
    cause: "credit",
    nextRetryAt: since,
    creditWait: { since, longestMs: 1_500_000 },
  });
}

it("says after a minute how long it can take, even when the clock lags behind", async () => {
  vi.useFakeTimers();
  const since = Date.now();
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(<Line since={since} />);
    await Promise.resolve();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(59_000);
  });
  expect(container.textContent).not.toContain("This can take up to");
  // The clock is set back while the person waits.
  vi.setSystemTime(since);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(container.textContent).toContain("This can take up to 25 minutes.");
  await act(async () => {
    root.unmount();
    await Promise.resolve();
  });
});
