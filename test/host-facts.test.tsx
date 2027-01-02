// @vitest-environment jsdom
import { act } from "react";
import {
  creditCauseRefusal,
  inferenceRefusalMessage,
} from "../../../apps/hub/src/inference/refusal.js";
import { starterCreditEndedMessage } from "@fungi.computer/agar/failure";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TimelineItem } from "../src/components/TimelineItem.js";
import {
  ParakeetHostFactsContext,
  plainModelFailure,
  type ParakeetHostFacts,
} from "../src/host-facts.js";
import type { TimelineItem as Row } from "../src/store/types.js";
import type { ModelFailure } from "@fungi.computer/mule";

Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
  configurable: true,
  value: true,
  writable: true,
});

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

function render(facts: ParakeetHostFacts, node: React.ReactNode) {
  const container = document.createElement("div");
  document.body.append(container);
  containers.push(container);
  act(() => {
    createRoot(container).render(
      <ParakeetHostFactsContext.Provider value={facts}>
        {node}
      </ParakeetHostFactsContext.Provider>,
    );
  });
  return container;
}

const failedText =
  "Model request failed (provider_unavailable). Retry the request.";
const failedRun: Row = {
  id: "error-0",
  kind: "assistant_message",
  isError: true,
  pending: false,
  at: 1,
  text: failedText,
  modelFailure: { provider: "openai", cause: { code: "provider_unavailable" } },
  usage: { cost: 0, tokens: 0 },
  providerError: "diagnostic",
  repeatCount: 4,
};

it("names the cause of a model failure in plain words and never shows the code", () => {
  expect(plainModelFailure(failedRun.modelFailure, failedText)).toEqual({
    unreachable: true,
    setup: false,
    chooseModel: false,
    usageLimit: false,
    needsCredit: false,
    message: "We could not reach the model provider.",
    detail: failedText,
  });
  expect(
    plainModelFailure(
      { provider: "openai", cause: { code: "provider_rejected", status: 400 } },
      "Model request failed (provider_rejected).",
    ),
  ).toEqual({
    unreachable: false,
    setup: false,
    chooseModel: false,
    usageLimit: false,
    needsCredit: false,
    message: "The model provider rejected the request (400).",
    detail: "Model request failed (provider_rejected).",
  });
  expect(plainModelFailure(undefined, failedText)).toBeUndefined();
});

it("keeps Fungi's account-failure sentence without changing the stored cause or showing a supplier status", () => {
  const text =
    "Fungi's connection to this model is down for a moment. We are on it; another model may work now.";
  const failure: ModelFailure = {
    provider: "openai",
    cause: { code: "provider_rejected", status: 402 },
  };
  const container = render(
    {},
    <TimelineItem
      item={{
        id: "account-failure",
        kind: "assistant_message",
        isError: true,
        pending: false,
        at: 1,
        text,
        modelFailure: failure,
      }}
    />,
  );
  expect(container.textContent).toContain(text);
  expect(container.textContent).not.toContain("402");
  expect(container.textContent).not.toContain("account needs payment");
  expect(failure.cause).toEqual({ code: "provider_rejected", status: 402 });
  // Part 1 does not rewrite old rows or an own-key provider's ordinary text.
  expect(plainModelFailure(failure, "Own-key details")?.message).toBe(
    "The model provider says its account needs payment (402).",
  );
});

it.each([
  ["rate-limit", "The model provider is rate limiting us (429)."],
  ["overloaded", "The model provider had an internal error (529)."],
  ["usage-limit-reached", "OpenAI usage limit reached."],
] as const)(
  "names the typed %s cause instead of a generic failure",
  (code, message) => {
    expect(
      plainModelFailure(
        { provider: "openai", cause: { code } },
        "Arbitrary display text, not a protocol.",
      ),
    ).toEqual({
      unreachable: false,
      setup: false,
      chooseModel: false,
      usageLimit: code === "usage-limit-reached",
      needsCredit: false,
      message,
      detail: "Arbitrary display text, not a protocol.",
    });
  },
);

it.each([
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
  ["openai-codex", "OpenAI"],
  ["cloudflare-workers-ai", "Cloudflare Workers AI"],
  ["custom-ai", "custom-ai"],
])(
  "names the %s provider for a typed usage limit without offering Retry",
  (provider, name) => {
    const retry = vi.fn();
    const text = `${name} usage limit reached.`;
    const modelFailure: ModelFailure = {
      provider,
      cause: { code: "usage-limit-reached", cause: "quota" },
    };
    const container = render(
      {},
      <TimelineItem
        item={{ ...failedRun, text, modelFailure, repeatCount: 1 }}
        onRetry={retry}
      />,
    );
    expect(container.querySelector(".caps-failure-line")?.textContent).toBe(
      `${name} usage limit reached.`,
    );
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).not.toMatch(/retry|try again/iu);
    expect(retry).not.toHaveBeenCalled();
  },
);

it("uses the typed cause, not provider prose, to decide whether Retry is offered", () => {
  const retry = vi.fn();
  const text = "Anthropic usage limit reached";
  const container = render(
    {},
    <TimelineItem
      item={{
        ...failedRun,
        text,
        modelFailure: {
          provider: "openai",
          cause: { code: "provider_rejected", status: 400 },
        },
        repeatCount: 1,
      }}
      onRetry={retry}
    />,
  );
  expect(container.querySelector(".caps-failure-line")?.textContent).toContain(
    "The model provider rejected the request (400).",
  );
  act(() => container.querySelector("button")?.click());
  expect(retry).toHaveBeenCalledOnce();
});

it("does not let retry prose change a typed usage-limit decision", () => {
  const text = "Anthropic says: Retry the request.";
  const container = render(
    {},
    <TimelineItem
      item={{
        ...failedRun,
        text,
        modelFailure: {
          provider: "openai",
          cause: { code: "usage-limit-reached" },
        },
        repeatCount: 1,
      }}
      onRetry={vi.fn()}
    />,
  );
  expect(container.querySelector(".caps-failure-line")?.textContent).toBe(
    "OpenAI usage limit reached.",
  );
  expect(container.querySelector("button")).toBeNull();
});

it("folds four identical failures into one line with a count and no raw code", () => {
  const container = render({}, <TimelineItem item={failedRun} />);
  expect(container.querySelectorAll(".caps-failure-line")).toHaveLength(1);
  expect(container.querySelector(".caps-failure-line")?.textContent).toContain(
    "We could not reach the model provider. · 4 tries",
  );
  expect(container.textContent).not.toContain("x4");
  // The raw code lives only behind the details disclosure.
  expect(
    container.querySelector(".caps-failure-line")?.textContent,
  ).not.toContain("provider_unavailable");
  expect(container.querySelector("details")?.textContent).toContain(
    "provider_unavailable",
  );
});

it("leaves a no-model failure to the composer's setup notice", () => {
  const container = render(
    {
      modelSetup: {
        state: "missing",
        fix: { label: "Add a model key", onSelect: vi.fn() },
      },
    },
    <TimelineItem item={failedRun} />,
  );
  expect(container.textContent).toBe("");
});

it("turns a setup_required run into the Connect a model fix, never a Retry", () => {
  const onSelect = vi.fn();
  const container = render(
    {
      modelSetup: {
        state: "unknown",
        fix: { label: "Add a model key", onSelect },
      },
    },
    <TimelineItem
      item={{
        ...failedRun,
        text: "Model request failed (setup_required). Connect a model first.",
        modelFailure: { provider: "openai", cause: { code: "setup_required" } },
        repeatCount: 1,
      }}
      onRetry={vi.fn()}
    />,
  );
  expect(container.textContent).toContain("Connect a model");
  expect(
    [...container.querySelectorAll("button")].map((b) => b.textContent),
  ).toEqual(["Add a model key"]);
  act(() => container.querySelector("button")?.click());
  expect(onSelect).toHaveBeenCalledOnce();
});

it("explains a model's tool limitation instead of a generic model failure", () => {
  const container = render(
    {},
    <TimelineItem
      item={{
        ...failedRun,
        text: "Model request failed (tools_unsupported). Pick a model marked tools.",
        modelFailure: {
          provider: "openai",
          cause: { code: "tools_unsupported" },
        },
        repeatCount: 1,
      }}
    />,
  );
  expect(container.querySelector(".caps-failure-line")?.textContent).toContain(
    "This model can’t use tools here. Pick one marked tools.",
  );
});

it("opens model settings for a tool limitation instead of retrying the same model", () => {
  const chooseModel = vi.fn();
  const retry = vi.fn();
  const container = render(
    {
      modelSetup: {
        state: "ready",
        fix: { label: "Add a model key", onSelect: chooseModel },
      },
    },
    <TimelineItem
      item={{
        ...failedRun,
        text: "Model request failed (tools_unsupported). Pick a model marked tools.",
        modelFailure: {
          provider: "openai",
          cause: { code: "tools_unsupported" },
        },
        repeatCount: 1,
      }}
      onRetry={retry}
    />,
  );
  expect(container.querySelector("button")?.textContent).toBe("Choose model");
  act(() => container.querySelector("button")?.click());
  expect(chooseModel).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});

it.each([null, 400])(
  "shows plain compacted when the engine does not count the earlier context (%s after)",
  (tokensAfter) => {
    const container = render(
      {},
      <TimelineItem
        item={{
          id: "unknown-count",
          kind: "compaction_divider",
          at: 1,
          tokensBefore: null,
          tokensAfter,
        }}
      />,
    );
    expect(container.querySelector('[role="separator"]')?.textContent).toBe(
      "compacted",
    );
  },
);

it("offers Add credit, never Retry, for a refusal typed insufficient_credit", () => {
  const addCredit = vi.fn();
  const run: Row = {
    ...failedRun,
    text: "Your Team already spent credit from a payment that was taken back. Add credit in [Billing](https://hub.example/teams/one/billing#team-billing); it pays that first.",
    modelFailure: { provider: "hub", cause: { code: "insufficient_credit" } },
    repeatCount: 1,
  };
  const container = render(
    { addCredit },
    <TimelineItem item={run} onRetry={() => undefined} />,
  );
  // The Hub's own reason, with its button for the link.
  expect(container.textContent).toContain(
    "Your Team already spent credit from a payment that was taken back. Add credit in Billing; it pays that first.",
  );
  expect(container.textContent).not.toContain("https://");
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Add credit"]);
  act(() => {
    buttons[0]?.click();
  });
  expect(addCredit).toHaveBeenCalledOnce();
  const bare = render({}, <TimelineItem item={run} />);
  expect(bare.querySelector("button")).toBeNull();
  // A failure saved with only its code still reads as words.
  const coded = render(
    {},
    <TimelineItem item={{ ...run, text: "insufficient_balance" }} />,
  );
  expect(coded.textContent).toContain(
    "Your Team does not have enough credit for this.",
  );
  // The saved code does not say which model ran, so none is suggested.
  expect(coded.textContent).not.toMatch(/cheaper model|Luna/u);
  expect(coded.textContent).not.toContain("insufficient");
});

it("says what a refused message needs and sends it again on the cheaper model", async () => {
  const chooseModel = vi.fn(() => Promise.resolve());
  const retry = vi.fn();
  const container = render(
    { addCredit: vi.fn(), chooseModel },
    <TimelineItem
      item={{
        ...failedRun,
        repeatCount: 1,
        modelFailure: {
          provider: "@fungi",
          cause: {
            code: "insufficient_credit",
            needsUsd: "0.10",
            cheaper: {
              providerId: "@fungi",
              modelId: "luna",
              name: "GPT-6 Luna",
            },
          },
        },
      }}
      onRetry={retry}
    />,
  );
  expect(container.textContent).toContain(
    "This model needs at least $0.10 free for this message.",
  );
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Add credit",
    "Use GPT-6 Luna",
  ]);
  await act(async () => {
    buttons[1]?.click();
    await Promise.resolve();
  });
  expect(chooseModel).toHaveBeenCalledWith({
    providerId: "@fungi",
    modelId: "luna",
  });
  expect(retry).toHaveBeenCalledOnce();
});

it.each([true, false])(
  "offers credit or a model of one's own side by side, and sends the message again once connected (%s)",
  async (connected) => {
    const retry = vi.fn();
    const connectModel = vi.fn(() => Promise.resolve(connected));
    const container = render(
      { addCredit: vi.fn(), connectModel },
      <TimelineItem
        item={{
          ...failedRun,
          repeatCount: 1,
          modelFailure: {
            provider: "@fungi",
            cause: { code: "insufficient_credit" },
          },
        }}
        onRetry={retry}
      />,
    );
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Add credit",
      "Connect a model",
    ]);
    await act(async () => {
      buttons[1]?.click();
      await Promise.resolve();
    });
    expect(connectModel).toHaveBeenCalledOnce();
    expect(retry).toHaveBeenCalledTimes(connected ? 1 : 0);
  },
);

it("shows retirement and opens model settings instead of retrying the retired model", () => {
  const chooseModel = vi.fn();
  const retry = vi.fn();
  const container = render(
    {
      modelSetup: {
        state: "ready",
        fix: { label: "Connect model", onSelect: chooseModel },
      },
    },
    <TimelineItem
      item={{
        ...failedRun,
        repeatCount: 1,
        modelFailure: {
          provider: "cloudflare-workers-ai",
          cause: { code: "model_retired", status: 410 },
        },
      }}
      onRetry={retry}
    />,
  );
  expect(container.querySelector(".caps-failure-line")?.textContent).toContain(
    "This model was retired by its provider. Pick another model.",
  );
  expect(container.querySelector("button")?.textContent).toBe("Choose model");
  act(() => container.querySelector("button")?.click());
  expect(chooseModel).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});

it("uses one complete shared credit notice for a member, with the known payer and explicit retry only", () => {
  const retry = vi.fn();
  const addCredit = vi.fn();
  const container = render(
    {
      addCredit,
      creditNotice: { canAddCredit: false, ownerName: "Robin" },
      modelSetup: {
        state: "ready",
        fix: { label: "Connect a model", onSelect: () => undefined },
      },
    },
    <TimelineItem
      item={{
        ...failedRun,
        repeatCount: 1,
        text: "Your Team is out of credit.",
        modelFailure: {
          provider: "@fungi",
          cause: { code: "insufficient_credit" },
        },
      }}
      onRetry={retry}
    />,
  );
  expect(container.textContent).toContain("Your Team is out of credit");
  expect(container.textContent).toContain("Ask Robin to add credit.");
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Try again"]);
  expect(retry).not.toHaveBeenCalled();
  expect(addCredit).not.toHaveBeenCalled();
  act(() => {
    buttons[0]?.click();
  });
  expect(retry).toHaveBeenCalledOnce();
});

it("uses only an authorized known balance on the Agent answer, never calls a reservation its price", () => {
  const container = render(
    {
      creditNotice: { canAddCredit: true, availableUsd: 0.08 },
      addCredit: vi.fn(),
    },
    <TimelineItem
      item={{
        ...failedRun,
        repeatCount: 1,
        text: "Your Team is out of credit.",
        modelFailure: {
          provider: "@fungi",
          cause: { code: "insufficient_credit", needsUsd: "0.10" },
        },
      }}
    />,
  );
  expect(container.textContent).toContain("Your Team is out of credit");
  expect(container.textContent).toContain("You have $0.08 left.");
  expect(container.textContent).toContain("needs at least $0.10");
  expect(container.textContent).not.toContain("costs about $0.10");
  expect(container.textContent).not.toContain(
    "Nothing was charged for this try",
  );
});

// Exercise the real Hub producer through the answer card, not a shorter copy
// that never includes the producer's Billing suffix or held-turn explanation.
it.each([
  [
    "credit_on_hold",
    "Credit on hold",
    false,
    "Credit is set aside for that work",
  ],
  [
    "credit_refilling",
    "Refill on its way",
    false,
    "Your Team’s automatic refill is on its way.",
  ],
  ["credit_arriving", "Credit on its way", false, "Your payment went through"],
  [
    "credit_disputed",
    "Credit on hold",
    true,
    "A card payment for your Team is disputed",
  ],
  [
    "credit_owed",
    "Credit owed",
    true,
    "Your Team already spent credit from a payment that was taken back.",
  ],
  [
    "starter_ended",
    "Starter credit ended",
    true,
    "Your $1 starter credit ended on January 8.",
  ],
] as const)(
  "keeps actual Hub %s truth and funding action on the answer card",
  (code, title, billing, meaning) => {
    const billingUrl = new URL("https://hub.invalid/teams/team-test/billing");
    const text =
      code === "starter_ended"
        ? creditCauseRefusal(
            starterCreditEndedMessage("1", "January 8"),
            billingUrl,
          )
        : inferenceRefusalMessage(code, billingUrl);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const addCredit = vi.fn();
    const retry = vi.fn();
    try {
      act(() => {
        root.render(
          <ParakeetHostFactsContext.Provider
            value={{ creditNotice: { canAddCredit: true }, addCredit }}
          >
            <TimelineItem
              item={{
                id: "credit-failed-turn",
                kind: "assistant_message",
                isError: true,
                pending: false,
                at: 1,
                text,
                modelFailure: {
                  provider: "@fungi",
                  cause: { code: "insufficient_credit" },
                },
                usage: { cost: 0, tokens: 0 },
                repeatCount: 1,
              }}
              onRetry={retry}
            />
          </ParakeetHostFactsContext.Provider>,
        );
      });
      expect(container.textContent).toContain(title);
      expect(container.textContent).toContain(meaning);
      expect(container.textContent).not.toContain("Your Team is out of credit");
      const funding = Array.from(container.querySelectorAll("button")).find(
        (button) => button.textContent === "Add credit",
      );
      expect(funding !== undefined).toBe(billing);
      expect(retry).not.toHaveBeenCalled();
      expect(addCredit).not.toHaveBeenCalled();
      if (funding !== undefined) {
        act(() => {
          funding.click();
        });
        expect(addCredit).toHaveBeenCalledOnce();
      }
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  },
);
