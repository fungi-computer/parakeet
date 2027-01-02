import { Button } from "@fungi.computer/caps/components/button";
import { Card } from "@fungi.computer/caps/components/card";
import { Input } from "@fungi.computer/caps/components/input";
import { KeycapButton } from "@fungi.computer/caps/components/keycap";
import { Status } from "@fungi.computer/caps/components/status";
import { isImeComposing } from "@fungi.computer/caps/lib/ime";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  useEffect,
  createContext,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";

import type { ParakeetWork } from "../commands/interactions.js";
import type { ApprovalCardController } from "../core/approval-card.js";
import type {
  ApprovalEntry,
  ApprovalCardCopy,
} from "../core/approval-decision.js";

/** A host-read balance sentence for this exact card, on compact screens. */
export const ApprovalCreditContext = createContext<
  | Readonly<{
      /** The exact card identity this balance was read for. */
      cardKey: string;
      /** The host's conservative after-this balance sentence. */
      text: string;
    }>
  | undefined
>(undefined);

/** Props for one request on the approval card. */
export type ApprovalCardProps = Readonly<{
  /** The request, and the only way to answer it. */
  card: ApprovalCardController;
  /** One-based place among every waiting request. */
  position?: number | undefined;
  /** Every waiting request. */
  total?: number | undefined;
  /** Put the next or the previous request on the card. */
  onMove?: ((delta: 1 | -1) => void) | undefined;
  /** Give the keyboard back to where the person came from. */
  onLeave: () => void;
}>;

/** Width of one character of the card's 13px monospace text. */
const characterWidth = 7.8;

/** Put the keyboard on the card's Deny button. */
export function focusApprovalCard(root: ParentNode | null): boolean {
  const deny = root?.querySelector<HTMLButtonElement>("[data-approval-deny]");
  deny?.focus();
  return deny !== null && deny !== undefined;
}

function Entries({
  entries,
  afterCost,
}: Readonly<{
  entries: readonly ApprovalEntry[];
  afterCost?: string | undefined;
}>) {
  return entries.map(({ label, value }, index) => (
    <div key={index} className="contents">
      <dt>{label}</dt>
      <dd>
        {value}
        {label !== "Cost" || afterCost === undefined ? null : (
          <p className="text-sm @min-[600px]:hidden">{afterCost}</p>
        )}
      </dd>
    </div>
  ));
}

/** How much of someone's message shows before "Show all". */
const outsideLines = 4;
const outsideCharacters = 280;

/** The message a reply answers: plain text, never markdown or live links. */
function Outside({
  outside,
}: Readonly<{ outside: NonNullable<ApprovalCardCopy["outside"]> }>) {
  const [whole, setWhole] = useState(false);
  const { words } = outside;
  const clipped =
    words === null ? null : words.split("\n").slice(0, outsideLines).join("\n");
  const short = clipped?.slice(0, outsideCharacters) ?? null;
  const long = short !== words;
  return (
    <div className="parakeet-approval-outside">
      <p className="parakeet-approval-quiet">
        {outside.author} · {outside.place}
        {outside.link === undefined ? null : (
          <>
            {" · "}
            <a
              className="link"
              href={outside.link}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open in Discord
            </a>
          </>
        )}
      </p>
      {words === null ? (
        <p className="text-sm">Could not load the message.</p>
      ) : (
        <>
          <p className="parakeet-approval-words">
            {whole || !long ? words : `${String(short)}…`}
          </p>
          {long && !whole ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                setWhole(true);
              }}
            >
              Show all
            </Button>
          ) : null}
        </>
      )}
    </div>
  );
}

/** The number that presses a button while the card has the keyboard. */
function KeyNumber({ value }: Readonly<{ value: string }>) {
  return (
    <span className="parakeet-approval-number" aria-hidden="true">
      {value}
    </span>
  );
}
const numbered = (value: string) => ({
  "aria-keyshortcuts": value,
  icon: <KeyNumber value={value} />,
});

/**
 * One request to approve, above the message box. It never takes the keyboard,
 * nothing on it is selected, and only its Approve button can approve. While the
 * card has the keyboard, each button's number presses it.
 */
export function ApprovalCard({
  card,
  position = 1,
  total = 1,
  onMove,
  onLeave,
}: ApprovalCardProps) {
  const view = useSyncExternalStore(card.subscribe, card.snapshot);
  const credit = useContext(ApprovalCreditContext);
  const afterCost = credit?.cardKey === card.key ? credit.text : undefined;
  const { copy, state } = view;
  const { dispatch } = card;
  const contentId = useId();
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const reason = useRef<HTMLInputElement>(null);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    dispatch({ type: "appear" });
    // Coming back to the tab shows the card anew. Not on window focus: Grove is
    // a frame, and the first click into it would then never approve.
    const appear = () => {
      if (document.visibilityState === "visible") dispatch({ type: "appear" });
    };
    document.addEventListener("visibilitychange", appear);
    return () => {
      document.removeEventListener("visibilitychange", appear);
    };
  }, [dispatch, afterCost]);
  useLayoutEffect(() => {
    const element = content.current;
    if (element === null) return undefined;
    const measure = () => {
      if (element.clientWidth > 0)
        card.resize(
          Math.max(20, Math.floor(element.clientWidth / characterWidth)),
        );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
    };
  }, [card, state.step]);
  // The keyboard follows a press into the step it opened, and only then.
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (state.step === "why-not") reason.current?.focus();
    else if (state.step === "rule")
      root.current
        ?.querySelector<HTMLButtonElement>("[data-approval-back]")
        ?.focus();
    // Deny stays in place in every other step: the keyboard waits there.
    else focusApprovalCard(root.current);
  }, [state.step]);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useLayoutEffect(() => {
    const element = root.current;
    return () => {
      // The keyboard was on a card that is gone: give it back.
      if (element?.contains(document.activeElement) === true) leave.current();
    };
  }, []);
  const step = (type: "deny" | "back" | "rule") => {
    pressed.current = card.snapshot().state.step !== "sending";
    dispatch({ type });
  };
  const buttons = () =>
    Array.from(root.current?.querySelectorAll("button") ?? []).filter(
      (button) => !button.disabled,
    );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isImeComposing(event)) return;
    const { key } = event;
    const press = key === "Enter" || key === " ";
    const inField = event.target === reason.current;
    if (event.ctrlKey || event.metaKey || event.altKey) {
      if (press) event.preventDefault();
      return;
    }
    if (press && event.repeat) {
      // A held key counts once.
      event.preventDefault();
      return;
    }
    if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (state.step === "why-not" || state.step === "rule") step("back");
      else onLeave();
      return;
    }
    if (key === "Tab") {
      // Backwards leaves the page's way: Deny is the card's only stop.
      if (event.shiftKey) focusApprovalCard(root.current);
      else {
        event.preventDefault();
        onLeave();
      }
      return;
    }
    if (inField) {
      if (key === "Enter") {
        event.preventDefault();
        step("deny");
      } else if (event.repeat && state.note === "") event.preventDefault(); // Still the 2 that opened this.
      return;
    }
    if (/^[1-9]$/u.test(key)) {
      event.preventDefault();
      // A held key counts once.
      if (!event.repeat)
        root.current
          ?.querySelector<HTMLButtonElement>(`[aria-keyshortcuts="${key}"]`)
          ?.click();
      return;
    }
    const area = content.current;
    const vertical = key === "ArrowUp" || key === "ArrowDown";
    if (vertical && area !== null && area.scrollHeight > area.clientHeight) {
      event.preventDefault();
      area.scrollBy({ top: key === "ArrowUp" ? -40 : 40 });
      return;
    }
    const back = key === "ArrowLeft" || key === "ArrowUp" || key === "k";
    if (back || key === "ArrowRight" || key === "ArrowDown" || key === "j") {
      event.preventDefault();
      const all = buttons();
      const at = all.findIndex((button) => button === document.activeElement);
      all[at + (back ? -1 : 1)]?.focus();
    }
  };
  const sending = state.step === "sending";
  const asking = state.step === "review" || sending;
  const several = total > 1 && onMove !== undefined;
  const rule = state.step === "rule" ? copy.rule : undefined;
  const quiet: Readonly<{
    id: string;
    label: string;
    expanded?: boolean;
    press: () => void;
  }>[] = [
    {
      id: "details",
      label: state.details ? "Hide details" : "Details",
      expanded: state.details,
      press: () => {
        dispatch({ type: "details" });
      },
    },
  ];
  if (view.hiddenLines !== undefined)
    quiet.unshift({
      id: "show-all",
      label: "Show all",
      press: () => {
        dispatch({ type: "show-all" });
      },
    });
  // The standing permission, on the closed card while it can still be given.
  const standing =
    asking && !state.ruleOn && copy.unshowable === undefined
      ? copy.rule
      : undefined;
  // Only Deny is a stop on the way through the page; the arrows reach the rest.
  return (
    <Card
      ref={root}
      aria-label={copy.heading}
      aria-busy={sending || undefined}
      className="parakeet-approval"
      data-kind="approval"
      data-phase={state.step}
      onKeyDown={onKeyDown}
      role="group"
    >
      <div className="parakeet-approval-head">
        <Status
          glyph="dot"
          size="compact"
          tone="warning"
          aria-label="Waiting for you"
        />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong>{rule?.title ?? copy.heading}</strong>
          {copy.with === undefined || rule !== undefined ? null : (
            <span className="parakeet-approval-quiet"> {copy.with}</span>
          )}
        </span>
        {several ? (
          <span className="parakeet-approval-queue">
            <Button
              size="xs"
              variant="ghost"
              aria-label="Previous request"
              tabIndex={-1}
              disabled={position <= 1}
              onClick={() => {
                onMove(-1);
              }}
            >
              <ChevronLeft size={14} />
            </Button>
            <span>
              {position} of {total}
            </span>
            <Button
              size="xs"
              variant="ghost"
              aria-label="Next request"
              tabIndex={-1}
              disabled={position >= total}
              onClick={() => {
                onMove(1);
              }}
            >
              <ChevronRight size={14} />
            </Button>
          </span>
        ) : null}
      </div>
      {state.step === "over" ? (
        <p role="status" className="text-sm">
          This request ended. Nothing ran.
        </p>
      ) : rule === undefined ? (
        <>
          {copy.beginning === undefined ? null : (
            <p className="text-sm">{copy.beginning}</p>
          )}
          {copy.summary === undefined ? null : (
            <p className="text-sm">{copy.summary}</p>
          )}
          {copy.outside === undefined ? null : (
            <Outside outside={copy.outside} />
          )}
          {copy.unshowable !== undefined ? (
            <p id={contentId} className="text-sm text-error">
              {copy.unshowable}
            </p>
          ) : view.content.length === 0 ? null : (
            <div
              ref={content}
              id={contentId}
              className="parakeet-approval-content"
              // A reply a person will read is set as prose, not as code.
              data-prose={copy.outside === undefined ? undefined : true}
              tabIndex={-1}
            >
              {view.content.map(({ label, value }, index) => (
                <div key={index}>
                  {label === "" ? null : (
                    <span className="parakeet-approval-quiet">{label}</span>
                  )}
                  <div>{value}</div>
                </div>
              ))}
              {view.hiddenLines === undefined ? null : (
                <div aria-hidden="true">…</div>
              )}
            </div>
          )}
          {state.ruleOn && copy.rule?.active !== undefined ? (
            <p className="text-sm" role="status">
              {copy.rule.active}
            </p>
          ) : null}
          <dl
            // The rows say what is approved when there is no content above.
            id={
              copy.unshowable === undefined && view.content.length === 0
                ? contentId
                : undefined
            }
          >
            <Entries entries={copy.facts} afterCost={afterCost} />
            {state.details ? <Entries entries={copy.details} /> : null}
          </dl>
          {state.step === "why-not" ? (
            <Input
              ref={reason}
              aria-label="Why not? The Agent reads this."
              placeholder="Why not? Enter sends it, also when empty."
              value={state.note}
              onChange={(event) => {
                dispatch({ type: "note", text: event.currentTarget.value });
              }}
            />
          ) : null}
        </>
      ) : (
        <>
          <dl>
            <Entries entries={rule.facts} />
          </dl>
          <p className="text-sm">{rule.body}</p>
          {rule.note === undefined ? null : (
            <p className="text-sm">{rule.note}</p>
          )}
        </>
      )}
      {state.step === "over" ? null : (
        <div className="parakeet-approval-foot">
          {/* A step keeps Deny where it was, so a double press stays on it. */}
          <div className="parakeet-approval-keys">
            {asking ? (
              copy.unshowable !== undefined ? null : (
                <KeycapButton
                  data-main=""
                  aria-describedby={contentId}
                  aria-disabled={!view.canApprove || undefined}
                  label={sending ? "Sending…" : "Approve once"}
                  {...numbered("1")}
                  tabIndex={-1}
                  tone="neutral"
                  onClick={() => {
                    dispatch({ type: "approve" });
                  }}
                />
              )
            ) : (
              <KeycapButton
                data-approval-back=""
                data-main={rule === undefined ? "" : undefined}
                label="Back"
                {...(rule === undefined ? undefined : numbered("1"))}
                tabIndex={rule === undefined ? -1 : 0}
                tone="neutral"
                onClick={() => {
                  step("back");
                }}
              />
            )}
            {rule === undefined ? (
              <KeycapButton
                data-approval-deny=""
                aria-disabled={sending || undefined}
                label="Deny"
                {...(asking ? numbered("2") : undefined)}
                tone="neutral"
                onClick={() => {
                  step("deny");
                }}
              />
            ) : (
              <KeycapButton
                data-main=""
                aria-disabled={!state.armed || undefined}
                label={rule.confirm}
                {...numbered("2")}
                tabIndex={-1}
                tone="neutral"
                onClick={() => {
                  pressed.current = state.armed;
                  dispatch({ type: "confirm-rule" });
                }}
              />
            )}
            {/* After Deny, so Deny stays put through every step. */}
            {standing === undefined ? null : (
              <KeycapButton
                aria-disabled={sending || undefined}
                label={standing.label}
                {...numbered(String(quiet.length + 3))}
                tabIndex={-1}
                tone="neutral"
                onClick={() => {
                  step("rule");
                }}
              />
            )}
          </div>
          <span className="flex-1" />
          {asking
            ? quiet.map(({ id, label, press, expanded }, index) => (
                <Button
                  key={id}
                  size="xs"
                  variant="ghost"
                  aria-expanded={expanded}
                  aria-keyshortcuts={String(index + 3)}
                  tabIndex={-1}
                  onClick={press}
                >
                  <KeyNumber value={String(index + 3)} />
                  {label}
                </Button>
              ))
            : null}
        </div>
      )}
    </Card>
  );
}

/** Cards of running work shown at once; the rest are only counted. */
const shownWork = 3;
const secondMs = 1000;

/** Whole seconds, then minutes and seconds. */
function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / secondMs));
  if (seconds < 60) return `${String(seconds)}s`;
  const rest = String(seconds % 60).padStart(2, "0");
  return `${String(Math.floor(seconds / 60))}m ${rest}s`;
}

function Elapsed({ since }: Readonly<{ since: number }>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, secondMs);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return <span className="parakeet-work-time">{duration(now - since)}</span>;
}

/** An approved request, on the card's frame, from the answer to its result. */
function WorkCard({ name, since, ended, actions }: Omit<ParakeetWork, "key">) {
  return (
    <Card
      aria-label={name}
      className="parakeet-work"
      data-kind="work"
      data-ended={ended?.tone}
      role="group"
    >
      <div className="parakeet-approval-head">
        <Status
          aria-hidden="true"
          glyph="dot"
          motion={ended === undefined ? "bounce" : "none"}
          size="compact"
          tone={ended?.tone ?? "info"}
        />
        <strong className="parakeet-work-name" title={name}>
          {name}
        </strong>
        {ended === undefined ? <Elapsed since={since} /> : null}
      </div>
      {ended === undefined ? null : (
        <p className="parakeet-work-words">{ended.words}</p>
      )}
      {actions === undefined ? null : (
        <div className="parakeet-work-actions">
          {actions.map((action) => (
            <Button
              key={action.label}
              size="xs"
              variant="outline"
              disabled={action.disabled}
              onClick={action.onSelect}
            >
              {action.label}
            </Button>
          ))}
        </div>
      )}
    </Card>
  );
}

/** The approved work waiting on its result; nothing when there is none. */
export function WorkCards({
  work,
}: Readonly<{ work: readonly ParakeetWork[] }>) {
  const more = work.length - shownWork;
  return (
    <>
      {work.slice(0, shownWork).map(({ key, ...card }) => (
        <WorkCard key={key} {...card} />
      ))}
      {more > 0 ? <p className="parakeet-work-more">+{more} more</p> : null}
    </>
  );
}
