import {
  approvalInputFields,
  approvalCostText,
  approvalSummaryWithoutPrice,
  approvalPlainFields,
  approvalTooLong,
  oneApprovalLine,
  visibleApprovalLines,
  visibleApprovalText,
} from "@fungi.computer/approvals/text";

/** The ledger facts an approval card reads; the approvals ledger's own view satisfies it. */
export type ApprovalFacts = Readonly<{
  /** The ledger's enforced ceiling, not a price inferred from its summary. */
  priceMilliunits?: number;
  /** Complete persisted JSON, byte-for-byte the input bound by the record digest. */
  inputJson: string | null;
  /** The durable record. */
  record: Readonly<{
    /** Identity of the record. */
    recordId: string;
    /** Changes whenever the record does; an answer names the revision it saw. */
    revision: number;
    /** Who asked. */
    requester: Readonly<{
      /** Name shown for the requesting Agent. */
      displayName: string;
      /** The Agent, when one asked. */
      agentId: string | null;
      /** The Session, when one asked. */
      sessionId: string | null;
      /** The principal that holds the request. */
      principalId: string;
    }>;
    /** The tool's module. */
    module: string;
    /** The tool's operation. */
    operation: string;
    /** Whether the tool writes inside Fungi or reaches outside it. */
    access: string;
    /** What the tool would be given, as the ledger describes it. */
    description: Readonly<{
      /** Display words supplied by the admitted App catalog, never derived from IDs. */
      subject?: Readonly<{
        /** Who wrote these words: the App's catalog, or the host itself. */
        origin?: "app" | "host";
        /** The App's published display name. */
        displayName: string;
        /** The operation's published human description. */
        operationLabel: string;
      }>;
      /** Separate host-built input facts. */
      fields?: readonly Readonly<{
        /** The input key's display label. */
        label: string;
        /** The host-formatted input value. */
        value: string;
      }>[];
      /** Fields omitted by the bounded ledger description. */
      omittedFields?: number;
      /** The consequence of this action: the host's words, or words that name the App saying them. */
      summary?: string;
      /** Size of the input in bytes. */
      inputBytes: number;
      /** Digest of the input. */
      inputSha256: string;
    }>;
    /** Whether the effect can be undone. */
    reversibility: string;
    /** When it was asked; the oldest request is shown first. */
    requestedAt: number;
    /** When the request lapses. */
    expiresAt: number;
  }>;
  /** The holder may answer it. */
  canAnswer: boolean;
  /** Digest of everything this card shows; an approval must carry it. */
  fingerprint?: string | null;
  /** What someone outside wrote, which this request answers. Never runs. */
  outside?: Readonly<{
    /** Where it was said. */
    place: string;
    /** The visitor's shortened name. */
    author: string;
    /** Null when the words could not be loaded. */
    words: string | null;
    /** The message in its own service. */
    link: string;
  }>;
}>;

/** What the host knows about a command the Agent asked to run outside the sandbox. */
export type ApprovalReview = Readonly<{
  /** The command line. */
  command: string;
  /** Where it would run. */
  cwd: string;
  /** Why the Agent says it needs it. */
  justification: string;
  /** A direct program, or shell text. */
  form: "direct" | "shell";
  /** A command, or an extension install. */
  kind: "exec" | "extension-install";
  /** The program and its arguments, when direct. */
  argv?: readonly string[];
  /** The command words an Always-allow rule would match. */
  prefix?: readonly string[];
  /** Everything an Always-allow rule would cover. */
  alwaysAllowCoverage?: string;
  /** Why no Always-allow rule is offered. */
  alwaysAllowUnavailableReason?: string;
  /** What running this command, or a reusable rule for it, risks. */
  risk?: Readonly<{
    /** The risk in one sentence, named once above the confirmation. */
    summary: string;
    /** The risk in full, shown under Details. */
    detail: string;
  }>;
}>;

/** One labelled value in a card's facts or details. */
export type ApprovalEntry = Readonly<{
  /** What the value is; empty when the heading already says it. */
  label: string;
  /** The value. */
  value: string;
}>;

/** A standing permission the person may give instead of one approval. */
export type ApprovalRuleCopy = Readonly<{
  /** The button that opens the second step. */
  label: string;
  /** The second step's question. */
  title: string;
  /** What the permission covers, whole. */
  body: string;
  /** Short labelled lines, such as a command prefix. */
  facts: readonly ApprovalEntry[];
  /** What the permission means for this project, named once. */
  note?: string | undefined;
  /** The button that gives the permission. */
  confirm: string;
  /** Said once it is on, while this request still waits. */
  active?: string | undefined;
}>;

function outsideCopy(
  outside: ApprovalFacts["outside"],
): ApprovalCardCopy["outside"] {
  if (outside === undefined) return undefined;
  return {
    place: visibleApprovalText(oneApprovalLine(outside.place)),
    author: visibleApprovalText(oneApprovalLine(outside.author)),
    words: outside.words === null ? null : visibleApprovalLines(outside.words),
    link: outside.link.startsWith("https://") ? outside.link : undefined,
  };
}

/** Everything one approval card shows, already safe to draw. */
export type ApprovalCardCopy = Readonly<{
  /** Who wants to do what. */
  heading: string;
  /** With which App, beside the heading. */
  with?: string | undefined;
  /** One sentence about the consequence: the host's own, or one naming the App that says it. */
  summary?: string | undefined;
  /**
   * The exact command, file or change, in full. Renderers clip it by lines.
   * Empty when the host's own rows in `facts` say it; Details then hold it.
   */
  content: readonly ApprovalEntry[];
  /** Said when `content` is only the beginning of the request, with its size. */
  beginning?: string | undefined;
  /** Where it runs, why the Agent wants it, and what the host adds. */
  facts: readonly ApprovalEntry[];
  /** Why the content cannot be shown, so it can only be denied. */
  unshowable?: string | undefined;
  /** Everything else, shown on demand. */
  details: readonly ApprovalEntry[];
  /** The standing permission, where the surface offers one. */
  rule?: ApprovalRuleCopy | undefined;
  /** The message being answered, shown above what would run. */
  outside?:
    | Readonly<{
        /** Where it was said. */
        place: string;
        /** The visitor's shortened name. */
        author: string;
        /** Null when the words could not be loaded. */
        words: string | null;
        /** Absent unless it is a web address. */
        link: string | undefined;
      }>
    | undefined;
}>;

const entries = (pairs: readonly (readonly [string, string])[]) =>
  pairs.map(([label, value]) => ({
    label: visibleApprovalText(label),
    value: visibleApprovalLines(value),
  }));

/** The most characters a card puts on screen; more is cut with an ellipsis. */
const showableLength = 200_000;
/** The same entries, cut where a card can draw no more of them. */
function drawable(all: readonly ApprovalEntry[]) {
  let room = showableLength;
  let cut = false;
  const content = all.flatMap(({ label, value }) => {
    if (room <= 0) {
      cut = true;
      return [];
    }
    const fits = value.length <= room;
    if (!fits) cut = true;
    const shown = fits ? value : `${value.slice(0, room)}…`;
    room -= label.length + value.length;
    return [{ label, value: shown }];
  });
  return { content, cut };
}
function recordDetails(
  view: ApprovalFacts,
  now: number,
): readonly (readonly [string, string])[] {
  const { record } = view;
  const remaining = Math.max(0, record.expiresAt - now);
  return [
    ...(view.inputJson === null
      ? []
      : ([["Complete input (JSON)", view.inputJson]] as const)),
    [
      "Agent",
      `${record.requester.displayName} · ${record.requester.agentId ?? "none"}`,
    ],
    ["Session", record.requester.sessionId ?? "none"],
    ["Requester", record.requester.principalId],
    ["Request", `${record.module}.${record.operation} · ${record.access}`],
    [
      "Input",
      `${record.description.inputBytes.toLocaleString()} bytes · SHA-256 ${record.description.inputSha256}`,
    ],
    [
      "Ends",
      `in ${String(Math.floor(remaining / 3_600_000))} h ${String(Math.floor((remaining % 3_600_000) / 60_000))} m if nobody answers. Nothing runs then.`,
    ],
    ["Record", `${record.recordId} · revision ${String(record.revision)}`],
  ];
}

/** A short catalog action reads as a verb; prose stays a label. */
function actionWords(label: string): string | undefined {
  const action = label.trim().replace(/\.$/u, "");
  return action.length === 0 || /[.!?\n]/u.test(action)
    ? undefined
    : `${action.charAt(0).toLowerCase()}${action.slice(1)}`;
}

/** The App and the action of one request, in the words its card uses. */
export function approvalWorkName(
  record: Pick<ApprovalFacts["record"], "module" | "operation" | "description">,
): string {
  const app = record.description.subject;
  return visibleApprovalText(
    oneApprovalLine(
      app === undefined
        ? `${record.module}.${record.operation}`
        : `${app.displayName}: ${actionWords(app.operationLabel) ?? app.operationLabel}`,
    ),
  );
}

/** How many rows of an App's input a card shows before Details. */
const appRows = 4;

function connectedToolCard(
  view: ApprovalFacts,
  inputJson: string,
  now: number,
): ApprovalCardCopy {
  const { description, requester, module, operation } = view.record;
  const app = description.subject;
  const action =
    app === undefined ? undefined : actionWords(app.operationLabel);
  const facts: (readonly [string, string])[] = [];
  if (app !== undefined && action === undefined)
    facts.push(["What", app.operationLabel]);
  // Under an App's words come our own rows of the real input, never its words.
  const plain =
    app?.origin === "app" ? approvalPlainFields(inputJson) : undefined;
  const shown = plain?.fields.slice(0, appRows);
  const rows = app?.origin === "host" ? (description.fields ?? []) : [];
  for (const { label, value } of rows) facts.push([label, value]);
  const rowsSayAll = rows.length > 0 && description.omittedFields === undefined;
  const more =
    plain === undefined
      ? 0
      : plain.more + plain.fields.length - (shown?.length ?? 0);
  const summary =
    view.priceMilliunits === undefined
      ? description.summary
      : approvalSummaryWithoutPrice(description);
  if (more > 0)
    facts.push([
      "Also in Details",
      `${String(more)} more ${more === 1 ? "value" : "values"}`,
    ]);
  return {
    heading: visibleApprovalText(
      app === undefined
        ? `${requester.displayName} wants to use ${module}.${operation}`
        : action === undefined
          ? `${requester.displayName} wants to use ${app.displayName}`
          : `${requester.displayName} wants to ${action}`,
    ),
    with:
      app === undefined || action === undefined || app.origin === "host"
        ? undefined
        : visibleApprovalText(`with ${app.displayName}`),
    summary: summary === undefined ? undefined : visibleApprovalText(summary),
    outside: outsideCopy(view.outside),
    // Details always hold the complete input.
    content: rowsSayAll ? [] : (shown ?? approvalInputFields(inputJson)),
    facts: entries(facts),
    // The heading is the App's own words; this line is ours.
    details: entries([["Operation", operation], ...recordDetails(view, now)]),
  };
}

function escapeCard(
  view: ApprovalFacts,
  review: ApprovalReview,
  home: string,
  now: number,
): ApprovalCardCopy {
  const prefix = review.prefix?.join(" ");
  const rule =
    prefix === undefined || review.alwaysAllowUnavailableReason !== undefined
      ? undefined
      : prefix;
  const folder =
    review.cwd === home
      ? "~"
      : home !== "" && review.cwd.startsWith(`${home}/`)
        ? `~${review.cwd.slice(home.length)}`
        : review.cwd;
  const facts: (readonly [string, string])[] = [
    ["Where", `${folder}, outside the sandbox, as you`],
    // One line, and no closing quote of its own: the Agent's words end here.
    [
      "Why",
      `“${oneApprovalLine(review.justification).replace(/[“”]/gu, '"')}” (the Agent's words)`,
    ],
  ];
  if (review.kind === "extension-install")
    facts.push([
      "Note",
      "Extensions run inside Fungi with access to every Agent.",
    ]);
  const details: (readonly [string, string])[] = [["Folder", review.cwd]];
  if (review.argv !== undefined)
    details.push(["Arguments", JSON.stringify(review.argv)]);
  if (review.alwaysAllowUnavailableReason !== undefined)
    details.push(["Rule", review.alwaysAllowUnavailableReason]);
  else if (review.form === "shell")
    details.push(["Rule", "Shell command: no Always-allow rule can match it."]);
  if (review.risk !== undefined)
    details.push(["Good to know", review.risk.detail]);
  return {
    heading: visibleApprovalText(
      `${view.record.requester.displayName} wants to ${review.kind === "extension-install" ? "install an extension" : "run a command"}`,
    ),
    content: entries([["", review.command]]),
    facts: entries(facts),
    details: entries([...details, ...recordDetails(view, now)]),
    rule:
      rule === undefined
        ? undefined
        : {
            label: "Always allow…",
            title: "Always allow this command in this project?",
            facts: entries([["Command prefix", rule]]),
            body: visibleApprovalLines(
              review.alwaysAllowCoverage ??
                `Any Workspace Agent here can then run \`${rule} …\` without asking.`,
            ),
            note:
              review.risk === undefined
                ? undefined
                : visibleApprovalText(review.risk.summary),
            confirm: "Always allow and run it now",
          },
  };
}

/**
 * The words of one approval. `home` shortens a folder inside it to `~`; `now`
 * dates the expiry.
 */
export function approvalCardCopy(
  view: ApprovalFacts,
  source: Pick<ApprovalSource, "review" | "family">,
  options: Readonly<{ home: string; now: number }>,
): ApprovalCardCopy {
  const inputJson = view.inputJson ?? "";
  const copy =
    source.review === undefined
      ? connectedToolCard(view, inputJson, options.now)
      : escapeCard(view, source.review, options.home, options.now);
  const unshowable =
    view.inputJson === null
      ? "The exact content is not available to you, so this can only be denied."
      : undefined;
  const { content, cut } = drawable(copy.content);
  return {
    ...copy,
    facts:
      view.priceMilliunits === undefined
        ? copy.facts
        : [
            { label: "Cost", value: approvalCostText(view.priceMilliunits) },
            ...copy.facts,
          ],
    content: unshowable === undefined ? content : [],
    beginning:
      unshowable === undefined && cut
        ? approvalTooLong(view.record.description.inputBytes)
        : undefined,
    unshowable,
    // Never cut: Details hold the complete input the fingerprint covers.
    details:
      view.record.reversibility === "irreversible-external"
        ? [{ label: "Undo", value: "Fungi can't undo this." }, ...copy.details]
        : copy.details,
    rule: copy.rule ?? source.family?.copy,
  };
}

/** What an answer was refused for, in words for the person. */
export function approvalRefusal(
  reason: string,
  decision: "approve" | "deny" | "always-allow",
  stands?: "approved" | "denied" | "withdrawn",
) {
  switch (reason) {
    case "stale-revision":
      return "This request changed while it was open. Nothing ran. Check it and press again.";
    case "already-answered":
      // Nobody decided a withdrawn request, so it names no other answer.
      if (stands === "withdrawn")
        return "This request was withdrawn because the work that asked for it ended or restarted. Nothing ran.";
      if (stands !== undefined)
        return `Already ${stands}, from another tab or person. That decision stands.`;
      return "This request changed. Look again before answering.";
    case "not-pending":
      return "This request changed. Look again before answering.";
    case "expired":
      return "This request expired. Nothing ran. Ask the Agent to try again.";
    case "not-found":
      return "This request is gone. Nothing ran. Ask the Agent to try again.";
    case "declined":
      return "This request was already denied. Nothing ran.";
    case "not-eligible":
      return decision === "always-allow"
        ? "Always allow isn't available for this command. Approve once or deny."
        : "You can't answer this request. Nothing ran. Ask whoever owns it.";
    case "not-granted":
    case "read-only":
      return "You aren't allowed to answer this request. Nothing ran. Ask whoever owns it.";
    case "fenced":
    case "identity-conflict":
      return "This request no longer matches what you saw. Nothing ran. Refresh and look again.";
    case "pending":
      return "This request hasn't been answered yet. Answer it first.";
    case "in-flight":
      return "This is already running. Wait for it to finish.";
    case "outcome-unknown":
      return "We can't tell whether this ran. Check before trying again.";
    case "not-attached":
      return "This session isn't connected anymore. Reconnect and try again. Nothing ran.";
    default:
      return "Couldn't answer this request. Nothing ran. Try again.";
  }
}

/** What the person decided. */
export type ApprovalDecision = "approve" | "deny" | "always-allow";

/** A decision, pinned to the revision the person saw. */
export type ApprovalAnswerInput = Readonly<{
  /** The record being answered. */
  recordId: string;
  /** Approve once, deny, or approve and keep a rule. */
  decision: ApprovalDecision;
  /** The revision on screen; a changed record refuses the answer. */
  expectedRevision: number;
  /**
   * The fingerprint of the card on screen; the ledger approves nothing else.
   * Absent when the host is from before fingerprints and gave none.
   */
  fingerprint?: string | null;
  /** Why it was denied, when the person said. */
  denialNote?: string;
}>;

/** How the owner took an answer; a refusal names its reason. */
export type ApprovalAnswerResult = Readonly<{
  /** `refused`, or whatever else the owner calls an accepted answer. */
  kind: string;
  /** Why it was refused. */
  reason?: string;
  /** The decision that stands, when another answer got there first. */
  stands?: "approved" | "denied" | "withdrawn";
}>;

/** Where approvals come from and where answers go. */
export type ApprovalSource = Readonly<{
  /** The record being shown, when there is one. */
  snapshot: () => ApprovalFacts | undefined;
  /** Observe the record changing. */
  subscribe: (listener: () => void) => () => void;
  /** What the host knows about the command, for an escape review. */
  review?: ApprovalReview | undefined;
  /** Answer it; a refusal names its reason. */
  answer: (input: ApprovalAnswerInput) => Promise<ApprovalAnswerResult>;
  /**
   * Read the request again and publish it, after an answer named an older one.
   * A source whose host pushes every change needs none.
   */
  reread?: () => Promise<void>;
  /** A standing permission this surface can give for the whole family of this tool. */
  family?:
    | Readonly<{
        /** What the person reads before giving it. */
        copy: ApprovalRuleCopy;
        /** Turn it on; false when it was refused. This request still waits. */
        enable: () => Promise<boolean>;
      }>
    | undefined;
}>;
