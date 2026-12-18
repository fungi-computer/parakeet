import { Card } from "@fungi.computer/caps/components/card";
import { Input } from "@fungi.computer/caps/components/input";
import { Checkbox } from "@fungi.computer/caps/components/checkbox";
import { KeycapButton } from "@fungi.computer/caps/components/keycap";
import { Listbox } from "@fungi.computer/caps/components/listbox";
import { isImeComposing } from "@fungi.computer/caps/lib/ime";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import type {
  AwaitingItem,
  DecisionIntent,
  DecisionRowView,
  DecisionView,
} from "../core/awaiting-answer.js";
import { useDecision } from "../use-decision.js";
import { PromptHeader } from "./InteractionPanel.js";

/** Props for a waiting decision, docked in place of the draft field. */
export type DecisionComposerProps = Readonly<{
  /** The waiting decision to answer. */
  item: AwaitingItem;
  /** One-based place among every waiting decision. */
  position: number;
  /** Every waiting decision. */
  total: number;
  /** Postpone the decision without answering it. */
  onLater: () => void;
  /** The person was typing in the composer, so focus follows into the list. */
  takeFocus: boolean;
  /**
   * Show a refusal as a toast and say whether anyone received it. When nobody
   * did (or without this), the card shows the text inline instead.
   */
  onRefusal?: ((message: string) => boolean) | undefined;
}>;

const kindNames = { question: "Question", approval: "Approval" } as const;

/**
 * A decision the Agent waits on, in the composer dock: the decision's rows,
 * an Other line, and Send / Later. It binds one waiting decision to its
 * reducer and draws the result.
 */
export function DecisionComposer({
  item,
  position,
  total,
  onLater,
  takeFocus,
  onRefusal,
}: DecisionComposerProps) {
  const decision = useDecision(item, { position, total, later: onLater });
  if (decision.view === undefined) return null;
  return (
    <DecisionPanel
      view={decision.view}
      dispatch={decision.dispatch}
      onLater={decision.later}
      takeFocus={takeFocus}
      onRefusal={onRefusal}
    />
  );
}

/**
 * Draw Parakeet's decision view with Caps parts and forward keys and clicks as
 * intents; the rules live in the reducer, so every surface answers alike.
 */
export function DecisionPanel({
  view,
  dispatch,
  onLater,
  takeFocus,
  onRefusal,
}: Readonly<{
  view: DecisionView;
  dispatch: (intent: DecisionIntent) => void;
  onLater: () => void;
  takeFocus: boolean;
  onRefusal?: ((message: string) => boolean) | undefined;
}>) {
  // A refusal is a toast, never text that reflows the card; it stays inline
  // only when no toast surface took it.
  const refused = view.status?.tone === "error" ? view.status.text : undefined;
  const [toasted, setToasted] = useState<string>();
  useEffect(() => {
    if (refused !== undefined && onRefusal?.(refused) === true)
      setToasted(refused);
  }, [refused, onRefusal]);
  const refusal = toasted === refused ? refused : undefined;
  const list = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (takeFocus) list.current?.focus();
  }, [takeFocus]);
  const rows = view.rows;
  const otherInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (view.other?.focused) otherInput.current?.focus();
  }, [view.other?.focused]);
  const sending = view.phase === "sending";
  const act = (event: KeyboardEvent, handled: boolean, run: () => void) => {
    if (!handled) return false;
    event.preventDefault();
    run();
    return true;
  };
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { key } = event;
    if (
      // Arrows and Vim's j/k move.
      act(event, key === "ArrowDown" || key === "j", () => {
        dispatch({ type: "move", delta: 1 });
      }) ||
      act(event, key === "ArrowUp" || key === "k", () => {
        dispatch({ type: "move", delta: -1 });
      }) ||
      // Enter picks a single choice; on the Other row it focuses the answer field.
      act(event, key === "Enter", () => {
        dispatch({ type: "enter" });
      }) ||
      // Space picks a single choice like Enter, and toggles one of several.
      act(event, key === " ", () => {
        dispatch({ type: view.multiple ? "toggle" : "enter" });
      }) ||
      act(event, key === "Escape", () => {
        dispatch({ type: "escape" });
      }) ||
      act(event, /^[1-9]$/u.test(key), () => {
        dispatch({ type: "pick", number: Number(key) });
      })
    )
      return;
  };
  // A multiple decision's marker is a Caps check, not `[x]` text. The row
  // itself is the control: the option owns aria-selected and the click, so
  // the check is drawn for sight only.
  const check = (row: DecisionRowView) => (
    <span aria-hidden="true" className="pointer-events-none flex shrink-0">
      <Checkbox checked={row.toggled} readOnly tabIndex={-1} />
    </span>
  );
  const words = (row: DecisionRowView) => (
    <span
      className="flex min-w-0 items-baseline gap-sm"
      title={[row.caption, row.description].filter(Boolean).join(" · ")}
    >
      {/* The answer is never cut: only its description gives way. */}
      <span
        className={`max-w-full shrink-0 [overflow-wrap:anywhere] ${row.destructive ? "text-error" : ""}`}
      >
        {view.multiple ? row.caption : row.text}
      </span>
      {row.description === undefined || view.submitOnSelect ? null : (
        <span className="min-w-0 truncate text-sm opacity-70">
          {row.description}
        </span>
      )}
    </span>
  );
  const rowContent = (row: DecisionRowView) =>
    view.multiple ? (
      <span className="flex items-start gap-xs">
        {check(row)}
        {words(row)}
      </span>
    ) : (
      words(row)
    );
  const picked = rows.find((row) => row.highlighted);
  return (
    <Card
      aria-label={view.label}
      className="parakeet-decision flex flex-col gap-xs p-sm"
      data-kind={view.kind}
      data-phase={view.phase}
      data-submit-on-select={view.submitOnSelect || undefined}
      role="group"
    >
      <div className="parakeet-decision-content">
        <PromptHeader
          request={{
            message: view.title,
            summary: view.summary,
            facts: view.submitOnSelect
              ? [
                  ...view.facts,
                  ...rows.flatMap((row) =>
                    row.description === undefined
                      ? []
                      : [{ label: row.label, value: row.description }],
                  ),
                ]
              : view.facts,
            body: view.body,
            bodyLabel: view.bodyLabel,
            details: view.details.length === 0 ? undefined : view.details,
          }}
          trailing={
            <span className="shrink-0 text-sm opacity-70">
              {view.counter ?? kindNames[view.kind]}
            </span>
          }
        />
        <Listbox<DecisionRowView>
          aria-label={view.title}
          className="parakeet-decision-list"
          getKey={(row) => String(row.index)}
          getLabel={(row) => row.label}
          isDisabled={() => sending}
          items={rows.filter((row) => row.kind === "option")}
          rootRef={list}
          renderItem={(row) => (
            <span data-highlight={row.highlighted || undefined}>
              {rowContent(row)}
            </span>
          )}
          onKeyDown={onListKey}
          {...(view.multiple
            ? {
                multiple: true as const,
                value: rows
                  .filter((row) => row.toggled)
                  .map((row) => String(row.index)),
                onValueChange: (
                  _value: string[],
                  selected: DecisionRowView[],
                ) => {
                  const clicked = rows.find(
                    (row) =>
                      selected.some((chosen) => chosen.index === row.index) !==
                      row.toggled,
                  );
                  if (clicked === undefined) return;
                  dispatch({ type: "pick", number: clicked.index + 1 });
                  if (clicked.kind === "option") dispatch({ type: "toggle" });
                },
              }
            : {
                value: picked === undefined ? null : String(picked.index),
                onValueChange: (
                  _value: string | null,
                  row: DecisionRowView | null,
                ) => {
                  if (row !== null) {
                    dispatch({ type: "pick", number: row.index + 1 });
                    if (view.submitOnSelect) dispatch({ type: "enter" });
                  }
                },
              })}
        />
        {view.other === undefined ? null : (
          <Input
            ref={otherInput}
            aria-label={view.other.label}
            placeholder={view.other.placeholder ?? view.other.label}
            value={view.other.text}
            maxLength={view.other.maxLength}
            disabled={sending}
            onFocus={() => {
              dispatch({ type: "pick", number: rows.length });
            }}
            onChange={(event) => {
              dispatch({ type: "type", text: event.currentTarget.value });
            }}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                dispatch({ type: "enter" });
              } else if (event.key === "Escape") {
                event.preventDefault();
                dispatch({ type: "escape" });
                list.current?.focus();
              }
            }}
          />
        )}
        {view.status === undefined || refusal !== undefined ? null : (
          <p
            className={
              view.status.tone === "error"
                ? "text-sm text-error"
                : "text-sm opacity-70"
            }
            role={view.status.tone === "error" ? "alert" : "status"}
          >
            {view.status.text}
          </p>
        )}
      </div>
      <div className="parakeet-decision-actions">
        <KeycapButton label="Later" tone="neutral" onClick={onLater} />
        <KeycapButton
          disabled={!view.canSend}
          label="Send"
          onClick={() => {
            dispatch({ type: "enter" });
          }}
          // A disabled Send is a muted key, never a tinted one that reads as an error.
          tone={view.canSend ? "primary" : "neutral"}
        />
      </div>
    </Card>
  );
}
