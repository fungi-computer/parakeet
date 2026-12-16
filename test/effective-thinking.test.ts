import { expect, it, vi } from "vitest";
import { memoryHost, fauxModelSource } from "@fungi.computer/shiitake/testing";
import { ShiitakeError } from "@fungi.computer/session-wire";
import {
  createWhistle,
  type WhistleInteraction,
} from "@fungi.computer/whistle";
import { parsePrompt, parsePromptAnswer } from "@fungi.computer/whistle/wire";
import {
  contributeModelCommands,
  type SessionModelCommandOptions,
} from "../src/model-commands.js";

it.each(["browser", "slash"] as const)(
  "%s picks the inherited model's thinking level through real SQLite",
  async (origin) => {
    const base = fauxModelSource([]);
    const host = await memoryHost({
      model: {
        acquire: async (input) => {
          const acquired = await base.acquire(input);
          const preference = input.preference ?? {
            providerId: "provider",
            modelId: "Default",
            reasoning: "high" as const,
          };
          return {
            ...acquired,
            model: {
              ...acquired.model,
              provider: preference.providerId,
              id: preference.modelId,
              reasoning: true,
            },
            preference,
          };
        },
      },
    });
    const session = host.agent.session(`fresh-${origin}`);
    const runtime = createWhistle();
    const prompts: ReturnType<typeof parsePrompt>[] = [];
    const interaction: WhistleInteraction = {
      signal: new AbortController().signal,
      run: (operation) => operation(),
      notify: () => undefined,
      prompt: (prompt) => {
        prompts.push(parsePrompt(prompt));
        return Promise.resolve(parsePromptAnswer(prompt, "low"));
      },
    };
    const modelOptions: SessionModelCommandOptions = {
      sourceId: origin,
      namespace: "session",
      models: [
        {
          providerId: "provider",
          providerName: "Provider",
          id: "Default",
          name: "Default",
          reasoning: ["low", "high"],
        },
      ],
      refreshModels: () => Promise.resolve([]),
      effectiveModel: () => session.modelPreference.read({ effective: true }),
    };
    contributeModelCommands(runtime, session, modelOptions);
    try {
      expect(await session.modelPreference.read()).toBeNull();
      expect(
        (
          await runtime.execute(
            { namespace: "session", id: "thinking" },
            { origin, interaction },
          )
        ).status,
      ).toBe("handled");
      expect(prompts).toMatchObject([
        {
          message: "Thinking level for Default",
          current: "high",
          options: [{ value: "default" }, { value: "low" }, { value: "high" }],
        },
      ]);
      expect(await session.modelPreference.read()).toEqual({
        providerId: "provider",
        modelId: "Default",
        reasoning: "low",
      });
    } finally {
      runtime.close();
      await host.close();
    }
  },
);

it.each(["no-levels", "no-provider"] as const)(
  "thinking handles %s without writing a preference",
  async (kind) => {
    const base = fauxModelSource([]);
    const refusal = new ShiitakeError(
      "model",
      "rejected",
      "No model provider is connected. Connect one in Model keys in Settings, then try again.",
    );
    const host = await memoryHost({
      model: {
        acquire: async (input) => {
          if (kind === "no-provider") throw refusal;
          const acquired = await base.acquire(input);
          return {
            ...acquired,
            model: { ...acquired.model, provider: "provider", id: "Default" },
          };
        },
      },
    });
    const session = host.agent.session(kind);
    const runtime = createWhistle();
    const prompt = vi.fn(() =>
      Promise.reject(new Error("No picker should open")),
    );
    contributeModelCommands(runtime, session, {
      sourceId: kind,
      namespace: "session",
      models:
        kind === "no-levels"
          ? [
              {
                providerId: "provider",
                providerName: "Provider",
                id: "Default",
                name: "Default",
                reasoning: [],
              },
            ]
          : [],
      refreshModels: () => Promise.resolve([]),
      effectiveModel: () => session.modelPreference.read({ effective: true }),
    });
    try {
      const outcome = await runtime.execute(
        { namespace: "session", id: "thinking" },
        {
          origin: "browser",
          interaction: {
            signal: new AbortController().signal,
            run: (operation) => operation(),
            notify: () => undefined,
            prompt,
          },
        },
      );
      expect(outcome).toMatchObject({
        status: "failed",
        error: {
          message:
            kind === "no-levels"
              ? "Default has no thinking levels."
              : refusal.message,
        },
      });
      expect(prompt).not.toHaveBeenCalled();
      expect(await session.modelPreference.read()).toBeNull();
    } finally {
      runtime.close();
      await host.close();
    }
  },
);

it("usage reports provider-recorded totals from a real SQLite Session", async () => {
  const { fauxAssistantMessage } =
    await import("@earendil-works/pi-ai/providers/faux");
  const { contributeSessionCommands } =
    await import("../src/session-commands.js");
  const reply = fauxAssistantMessage("A recorded reply");
  const { createAssistantMessageEventStream } =
    await import("@earendil-works/pi-ai/utils/event-stream");
  const recorded = {
    ...reply,
    usage: {
      input: 987,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 987,
      cost: {
        input: 0.02,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0.02,
      },
    },
  };
  const base = fauxModelSource([]);
  const host = await memoryHost({
    model: {
      acquire: async (input) => ({
        ...(await base.acquire(input)),
        stream: () => {
          const events = createAssistantMessageEventStream();
          events.push({ type: "done", reason: "stop", message: recorded });
          events.end(recorded);
          return events;
        },
      }),
    },
  });
  const session = host.agent.session("usage-native");
  const runtime = createWhistle();
  try {
    await session.command({
      type: "prompt",
      requestId: "native-usage",
      delivery: "followUp",
      text: "Reply once",
    });
    await host.settle("usage-native");
    contributeSessionCommands(runtime, session, {
      sourceId: "stats-native",
      namespace: "session",
      sessionResumeAvailable: false,
      forkAvailable: false,
    });
    expect(
      await runtime.execute(
        { namespace: "session", id: "usage" },
        { origin: "browser" },
      ),
    ).toEqual({
      status: "handled",
      result: "Usage: 987 tok · $0.02 this chat.",
    });
  } finally {
    runtime.close();
    await host.close();
  }
});
