import { createWhistle, type WhistleRuntime } from "@fungi.computer/whistle";
import { describe, expect, it } from "vitest";

import {
  contributeReloadCommand,
  runSlashDraft,
  type ReloadSource,
} from "../src/headless.js";

/** Collect the notices a command sends to its human. */
function noticing(runtime: WhistleRuntime, notices: string[]) {
  return runtime.present(() => ({
    interaction: {
      run: (operation) => operation(),
      signal: new AbortController().signal,
      prompt: () => Promise.reject(new Error("No prompts in this test")),
      notify: (notice) => {
        notices.push(notice.type === "handoff" ? notice.url : notice.message);
      },
    },
    settle: () => undefined,
  }));
}

describe("shared /reload", () => {
  it("refreshes only owners that support it and reports every category", async () => {
    const runtime = createWhistle();
    const notices: string[] = [];
    const reloaded: string[] = [];
    noticing(runtime, notices);
    const sources: ReloadSource[] = [
      {
        name: "model catalog",
        effect: "now",
        reload: () => {
          reloaded.push("models");
          return Promise.resolve();
        },
      },
      {
        name: "terminal colors",
        effect: "now",
        reload: () => Promise.reject(new Error("palette query refused")),
      },
      { name: "skills", effect: "next_turn" },
      {
        name: "client extensions",
        effect: "unsupported",
        reason: "no unload lifecycle",
      },
    ];
    const lease = contributeReloadCommand(runtime, {
      sourceId: "reload-test",
      namespace: "reload-test",
      sources: () => sources,
    });
    try {
      const outcome = await runSlashDraft(
        "/reload",
        runtime,
        () => undefined,
        "slash",
      );
      expect(reloaded).toEqual(["models"]);
      expect(outcome).toMatchObject({
        status: "failed",
        error: {
          code: "reload_failed",
          message:
            "Reloaded: model catalog.\nFailed: terminal colors (palette query refused).",
        },
      });
      expect(notices).toEqual([]);
    } finally {
      lease.dispose();
    }
  });

  it("never reports a refresh when no owner supports one", async () => {
    const runtime = createWhistle();
    const notices: string[] = [];
    noticing(runtime, notices);
    const lease = contributeReloadCommand(runtime, {
      sourceId: "reload-empty",
      namespace: "reload-empty",
      sources: () => [
        { name: "keybindings", effect: "unsupported", reason: "no file" },
      ],
    });
    try {
      await runSlashDraft("/reload", runtime, () => undefined, "slash");
      expect(notices[0]?.split("\n")[0]).toBe("Nothing could be reloaded.");
    } finally {
      lease.dispose();
    }
  });
});

it("reload details exposes the full report only when requested", async () => {
  const runtime = createWhistle();
  const notices: string[] = [];
  noticing(runtime, notices);
  contributeReloadCommand(runtime, {
    sourceId: "reload-details",
    namespace: "reload-details",
    sources: () => [
      { name: "colours", effect: "now", reload: () => Promise.resolve() },
      { name: "skills", effect: "next_turn" },
      { name: "extensions", effect: "unsupported", reason: "restart required" },
    ],
  });
  try {
    await runSlashDraft("/reload", runtime, () => undefined, "slash");
    await runSlashDraft("/reload details", runtime, () => undefined, "slash");
    expect(notices[0]).toBe("Reloaded: colours.");
    expect(notices[1]).toContain("Re-read at the next turn: skills.");
    expect(notices[1]).toContain("extensions (restart required)");
  } finally {
    runtime.close();
  }
});
