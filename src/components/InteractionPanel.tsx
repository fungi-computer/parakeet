import { Check } from "lucide-react";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Badge } from "@fungi.computer/caps/components/badge";
import { Button } from "@fungi.computer/caps/components/button";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { Disclosure } from "@fungi.computer/caps/components/disclosure";
import { Field } from "@fungi.computer/caps/components/field";
import { Input } from "@fungi.computer/caps/components/input";
import { Listbox } from "@fungi.computer/caps/components/listbox";
import { Status } from "@fungi.computer/caps/components/status";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@fungi.computer/caps/components/tabs";
import { Display } from "@fungi.computer/caps/components/surface";
import type {
  WhistleInteractionHost,
  WhistlePendingPrompt,
} from "@fungi.computer/whistle/interaction";
import type { WhistlePromptOption } from "@fungi.computer/whistle";
import { BrainMark, CostMark } from "./ModelMarks.js";
import {
  useMemo,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";

/** The interaction to draw and the page's close callback. */
export type InteractionPanelProps = Readonly<{
  /** The renderer-neutral interaction store. */
  host: WhistleInteractionHost;
  /** Close a settled interaction. */
  onClose?: () => void;
}>;

/** The text every prompt carries above its choices. */
export type PromptContent = Pick<
  WhistlePendingPrompt["request"],
  "message" | "summary" | "facts" | "body" | "bodyLabel" | "details"
>;

/** Summary, facts, long text and on-demand details: the shared modal anatomy. */
export function PromptHeader({
  request,
  trailing,
  heading = false,
}: Readonly<{
  request: PromptContent;
  heading?: boolean;
  /** Drawn at the end of the title line, e.g. a `1 of 3` marker. */
  trailing?: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const entries = (list: PromptContent["facts"]) =>
    list === undefined ? null : (
      <DataList density="compact">
        {list.map((entry) => (
          // Facts read as one block of label/value lines, with no rules between.
          <DataRow key={entry.label} className="after:hidden">
            <span className="text-sm opacity-70">{entry.label}</span>{" "}
            <span className="min-w-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
              {entry.value}
            </span>
          </DataRow>
        ))}
      </DataList>
    );
  return (
    <>
      <div className="parakeet-prompt-heading">
        {heading ? (
          <div className="flex items-center justify-between gap-sm">
            <h2 className="min-w-0 whitespace-pre-wrap break-words text-lg font-semibold [overflow-wrap:anywhere]">
              {request.message}
            </h2>
            {trailing}
          </div>
        ) : trailing === undefined ? (
          <p className="min-w-0 whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">
            {request.message}
          </p>
        ) : (
          <div className="flex items-baseline justify-between gap-sm">
            <p className="min-w-0 whitespace-pre-wrap break-words font-medium [overflow-wrap:anywhere]">
              {request.message}
            </p>
            {trailing}
          </div>
        )}
      </div>
      <div className="parakeet-prompt-facts">
        {request.summary === undefined ? null : (
          <p className="whitespace-pre-wrap break-words text-sm opacity-70 [overflow-wrap:anywhere]">
            {request.summary}
          </p>
        )}
        {entries(request.facts)}
        {request.body === undefined ? null : (
          <p className="line-clamp-3 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
            {request.bodyLabel === undefined ? null : (
              <span className="text-sm opacity-70">{request.bodyLabel} </span>
            )}
            {request.body}
          </p>
        )}
        {request.details === undefined && request.body === undefined ? null : (
          <Disclosure
            open={open}
            onOpenChange={setOpen}
            summary={<span className="text-base-content">Details</span>}
          >
            <div className="parakeet-prompt-details overflow-y-auto">
              {request.body === undefined ? null : (
                <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                  {request.body}
                </p>
              )}
              {entries(request.details)}
            </div>
          </Disclosure>
        )}
      </div>
    </>
  );
}

/** A fixed 16px slot so the coin and brain columns stay put on every row. */
function MarkSlot<Level extends number>({
  mark,
  children,
}: Readonly<{
  mark: { level: Level; label: string } | undefined;
  children: (level: Level) => ReactNode;
}>) {
  return (
    <span
      className="size-4 shrink-0"
      role={mark === undefined ? undefined : "img"}
      aria-label={mark?.label}
      title={mark?.label}
    >
      {mark === undefined ? null : children(mark.level)}
    </span>
  );
}

const none: readonly WhistlePromptOption[] = [];

function PromptView({
  host,
  pending,
}: Readonly<{ host: WhistleInteractionHost; pending: WhistlePendingPrompt }>) {
  const [text, setText] = useState("");
  const request = pending.request;
  const [chosenSort, setSort] = useState<string | undefined>(undefined);
  const options = request.type === "choice" ? request.options : none;
  const sort =
    chosenSort ??
    (request.type === "choice" ? request.sorts?.[0]?.id : undefined);
  const marked = options.some((option) => option.marks !== undefined);
  const items = useMemo(
    () =>
      sort === undefined
        ? options
        : [...options].sort(
            (a, b) =>
              (a.ranks?.[sort] ?? options.length) -
              (b.ranks?.[sort] ?? options.length),
          ),
    [options, sort],
  );
  if (request.type === "choice")
    return (
      <div className="flex flex-col gap-xs">
        <PromptHeader
          request={request}
          heading
          trailing={
            request.sorts === undefined ? undefined : (
              <Tabs
                value={sort ?? ""}
                onValueChange={setSort}
                className="w-auto"
              >
                <TabsList
                  variant="segmented"
                  aria-label="Sort models"
                  className="w-auto"
                >
                  {request.sorts.map(({ id, label }) => (
                    <TabsTrigger key={id} value={id} className="px-xs">
                      {label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            )
          }
        />
        <Listbox<WhistlePromptOption>
          aria-label={request.message}
          className="[&>[role=option]]:py-xs"
          items={items}
          value={request.current ?? null}
          getKey={(option) => option.value}
          getLabel={(option) => option.label}
          onValueChange={(value) => {
            if (value !== null) host.answer(pending.sequence, value);
          }}
          renderItem={(option, _active, { selected }) => (
            <span
              className={`flex flex-col${option.destructive === true ? " text-error" : ""}`}
            >
              <span className="flex items-center gap-xs">
                <span className="size-4 shrink-0">
                  {selected ? <Check aria-hidden="true" size={16} /> : null}
                </span>
                {/* A phone has no room beside a whole name: tags go under it. */}
                <span className="flex min-w-0 flex-1 items-center gap-xs max-sm:-my-xs max-sm:flex-col max-sm:items-start max-sm:gap-0">
                  <span className="min-w-0 flex-1 truncate max-sm:w-full max-sm:flex-none max-sm:leading-4">
                    {option.label}
                  </span>
                  {option.tags === undefined ? null : (
                    <span className="flex shrink-0 gap-2xs">
                      {option.tags.map((tag) => (
                        <Badge
                          key={tag}
                          size="sm"
                          variant="quiet"
                          className="-my-2xs shrink-0 max-sm:my-0 max-sm:min-h-0! max-sm:py-0! max-sm:leading-[0.875rem]!"
                        >
                          {tag}
                        </Badge>
                      ))}
                    </span>
                  )}
                </span>
                {marked ? (
                  <>
                    <MarkSlot mark={option.marks?.cost}>
                      {(level) => <CostMark level={level} />}
                    </MarkSlot>
                    <MarkSlot mark={option.marks?.smarts}>
                      {(level) => <BrainMark level={level} />}
                    </MarkSlot>
                  </>
                ) : null}
              </span>
              {option.description === undefined ? null : (
                <span className="text-sm opacity-70">{option.description}</span>
              )}
            </span>
          )}
        />
      </div>
    );
  if (request.type === "confirmation")
    return (
      <div className="flex flex-col gap-sm">
        <PromptHeader request={request} heading />
        <div className="flex justify-end gap-xs">
          <Button
            // A destructive question focuses the safe answer, which comes first.
            autoFocus={request.destructive === true}
            variant="ghost"
            onClick={() => host.answer(pending.sequence, false)}
          >
            {request.cancelLabel ?? "Cancel"}
          </Button>
          <Button
            variant={request.destructive === true ? "destructive" : "primary"}
            onClick={() => host.answer(pending.sequence, true)}
          >
            {request.confirmLabel ?? "Confirm"}
          </Button>
        </div>
      </div>
    );
  // A decision is answered in the composer; no dialog ever receives one.
  if (request.type === "decision") return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    host.answer(pending.sequence, text);
  };
  return (
    <form className="flex flex-col gap-sm" onSubmit={submit}>
      {request.summary === undefined &&
      request.facts === undefined &&
      request.body === undefined ? null : (
        <PromptHeader request={request} />
      )}
      <Field label={request.message}>
        <Input
          autoComplete="off"
          autoFocus
          placeholder={request.placeholder}
          type={request.secret === true ? "password" : "text"}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
      </Field>
      <div className="flex justify-end">
        <Button type="submit">Continue</Button>
      </div>
    </form>
  );
}

/**
 * Browser renderer for one Whistle interaction. It draws the same host
 * snapshot the terminal draws; the command, not the page, defines the steps.
 */
export function InteractionPanel({ host, onClose }: InteractionPanelProps) {
  const state = useSyncExternalStore(host.subscribe, host.snapshot);
  const choice = state.prompt?.request.type === "choice";
  const redundantChoiceTitle =
    choice &&
    state.message?.type === "progress" &&
    state.message.message === state.title;
  // A confirmation is its own title and carries its own way out.
  const confirmation = state.prompt?.request.type === "confirmation";
  const active = state.status === "working" || state.status === "prompting";
  return (
    <section
      aria-label={state.title}
      className="flex flex-col gap-sm"
      data-status={state.status}
    >
      {choice || confirmation ? null : (
        <h2 className="text-lg font-semibold">{state.title}</h2>
      )}
      {state.handoff === undefined ? null : (
        <Display density="compact">
          <div className="flex flex-col gap-xs p-sm">
            <span className="text-sm">
              {state.handoff.message ??
                (state.handoff.code === undefined
                  ? "Continue in your browser"
                  : "Open this page and enter the code")}
            </span>
            <a
              className="link break-all font-mono"
              href={state.handoff.url}
              rel="noreferrer"
              target="_blank"
            >
              {state.handoff.url}
            </a>
            {state.handoff.code === undefined ? null : (
              <span className="font-mono text-2xl tracking-widest">
                {state.handoff.code}
              </span>
            )}
          </div>
        </Display>
      )}
      {state.message === undefined ||
      state.status === "failed" ||
      redundantChoiceTitle ? null : (
        <p className="flex items-center gap-xs">
          <Status
            tone={state.message.type === "success" ? "success" : "info"}
            motion={
              state.message.type === "progress" && active ? "pulse" : "none"
            }
          />
          {state.message.message}
        </p>
      )}
      {state.links.map((link) => (
        <a
          key={link.url}
          className="link break-all"
          href={link.url}
          rel="noreferrer"
          target="_blank"
        >
          {link.label ?? link.url}
        </a>
      ))}
      {state.prompt === undefined ? null : (
        <PromptView
          key={state.prompt.sequence}
          host={host}
          pending={state.prompt}
        />
      )}
      {state.status === "failed" ? (
        <Alert
          tone="error"
          title="That did not work"
          description={state.failure}
        />
      ) : null}
      <div className="flex justify-end gap-xs">
        {active && !confirmation ? (
          <Button variant="ghost" onClick={host.cancel}>
            Cancel
          </Button>
        ) : null}
        {state.status === "failed" ? (
          <>
            <Button
              variant="ghost"
              onClick={() => {
                host.cancel();
                onClose?.();
              }}
            >
              Close
            </Button>
            {!state.retryable ? null : (
              <Button onClick={host.retry}>Try again</Button>
            )}
          </>
        ) : null}
        {state.status === "done" || state.status === "cancelled" ? (
          <Button onClick={onClose}>Done</Button>
        ) : null}
      </div>
    </section>
  );
}
