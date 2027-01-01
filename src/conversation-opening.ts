import { Deferred, Effect } from "effect";
import { ConversationCodeUnavailable } from "./conversation-code.js";
import { failureMessage } from "@fungi.computer/agar/errors";
import type { AppRoot } from "@fungi.computer/agar";
import { openAppAgent } from "@fungi.computer/agar/agents";
import { seedSessionQuery, type ParakeetSession } from "./headless.js";
import type { ParakeetPromptResult } from "./session.js";
import type { QueryClient } from "@tanstack/react-query";
import {
  createSessionClient,
  type AbortCommand,
  type BranchCommand,
  type CancelCommand,
  type SendNowCommand,
  type CancelResult,
  type CompactCommand,
  type ForkCommand,
  type ForkedSession,
  type OperatorCommand,
  type PromptCommand,
  type SessionCommand,
  type TitleCommand,
  type SessionAgent,
  type SessionEventSourceConstructor,
  type Session as WireSession,
} from "@fungi.computer/session-wire";
import { ShiitakeError } from "@fungi.computer/session-wire";
import {
  EventSource as EventSourceImplementation,
  type EventSourceFetchInit,
} from "eventsource";

export type OpenConversation<Session extends ParakeetSession = WireSession> =
  Readonly<{
    agentId: string;
    sessionId: string;
    session: Session;
  }>;

export type PendingSelection = Readonly<{
  agentId: string;
  sessionId: string;
}>;

export type InboxClient = Pick<
  SessionAgent,
  "createSession" | "deleteSession" | "session" | "close"
>;
type Opening = PendingSelection & { close: () => void; rebind: () => void };

/** What the opening owner needs of a client: one addressable Session, closable. */
export type OpeningClient<Session extends ParakeetSession = WireSession> =
  Readonly<{
    session: (sessionId: string) => Session;
    close: () => Promise<void>;
  }>;

/** The owner's own view of its services; a full {@link Services} satisfies it. */
export type OpeningServices<Session extends ParakeetSession = WireSession> =
  Readonly<{
    openAgent: typeof openAppAgent;
    createClient: (
      options: Parameters<typeof createSessionClient>[0],
    ) => OpeningClient<Session> | Promise<OpeningClient<Session>>;
  }>;

export type Services = Readonly<{
  openAgent: typeof openAppAgent;
  createClient: (
    options: Parameters<typeof createSessionClient>[0],
  ) => InboxClient | Promise<InboxClient>;
}>;

/**
 * How long opening one conversation may take, from reaching its Agent to its
 * first read and the host's selection report. A healthy open takes well under
 * a second; this is generous so a slow host never trips it, and it exists so a
 * host that never answers ends in a stated failure, not "Opening
 * conversation…" for good.
 */
const defaultOpenDeadlineMs = 20_000;

/** Rejects with a plain cause when the open has not settled within `ms`. */
function withOpenDeadline(work: Promise<void>, ms: number): Promise<void> {
  const seconds = Math.max(1, Math.round(ms / 1000));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(
          `the conversation did not open within ${String(seconds)} ${seconds === 1 ? "second" : "seconds"}`,
        ),
      );
    }, ms);
  });
  return Promise.race([work, limit]).finally(() => {
    clearTimeout(timer);
  });
}

/** How long a closing conversation waits for its sends to settle. */
const sendSettleLimitMs = 30_000;

/** A Session whose commands and uploads drain before their transport closes. */
type WorkTracking<Session extends ParakeetSession> = {
  session: Session;
  settled: () => Promise<void>;
};

/**
 * Track commands and uploads in flight while retaining this exact Session.
 * Commands keep their existing acknowledgement bound; file transfers keep
 * their own cancellation and startup/busy bounds.
 */
function trackWork<Session extends ParakeetSession>(
  session: Session,
): WorkTracking<Session> {
  const inFlight = new Set<Promise<void>>();
  const transfers = new Set<Promise<void>>();
  const note = (sent: Promise<unknown>, pending = inFlight): void => {
    const ended: Promise<void> = sent.then(
      () => {
        pending.delete(ended);
      },
      () => {
        pending.delete(ended);
      },
    );
    pending.add(ended);
  };
  function command(
    input: PromptCommand | CompactCommand,
  ): Promise<ParakeetPromptResult>;
  function command(
    input: CancelCommand | SendNowCommand,
  ): Promise<CancelResult>;
  function command(
    input: AbortCommand | BranchCommand | OperatorCommand | TitleCommand,
  ): Promise<undefined>;
  function command(input: ForkCommand): Promise<ForkedSession>;
  function command(
    input: SessionCommand,
  ): Promise<ParakeetPromptResult | CancelResult | ForkedSession | undefined>;
  function command(input: SessionCommand) {
    const sent = session.command(input);
    note(sent);
    return sent;
  }
  const tracked: Session = {
    ...session,
    command,
    withdraw: (requestId: string) => {
      const sent = session.withdraw(requestId);
      note(sent);
      return sent;
    },
  };
  const uploads = session.uploads;
  if (uploads !== undefined) {
    // Discovery is metadata that client closure must be able to cancel.
    // Only invoking its returned function starts file-transfer work to drain.
    Object.assign(tracked, {
      uploads: () =>
        uploads().then((upload) =>
          upload === null
            ? null
            : (
                file: Parameters<typeof upload>[0],
                options: Parameters<typeof upload>[1],
              ) => {
                const sent = upload(file, options);
                note(sent, transfers);
                return sent;
              },
        ),
    });
  }
  return {
    session: tracked,
    settled: async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, sendSettleLimitMs);
      });
      // Uploads carry their own cancellation and startup/busy bounds. Do not
      // apply the command acknowledgement limit to an already transferring file.
      await Promise.all([
        Promise.race([Promise.all(inFlight), limit]),
        Promise.all(transfers),
      ]);
      clearTimeout(timer);
    },
  };
}

/** Seed Parakeet's shared query with the bounded read before mounting its watch. */
function prepareConversation(
  queryClient: QueryClient,
  session: ParakeetSession,
) {
  let cancelled = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  // A new Agent may still be receiving its first redaction facts. Only
  // repeat the baseline read, within the opening's existing deadline.
  const readBaseline = async () => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await session.read();
      } catch (cause) {
        if (
          !(cause instanceof ShiitakeError) ||
          cause.boundary !== "runtime" ||
          cause.cause !== "unavailable" ||
          attempt >= (cause.retryHint === "redaction-unavailable" ? 8 : 1)
        )
          throw cause;
        if (cancelled) return undefined;
        const delay = Math.min(150 * 2 ** attempt, 4_000);
        await new Promise<void>((resolve) => {
          retryTimer = setTimeout(resolve, delay);
        });
      }
    }
  };
  let cancel!: () => void;
  const cancelledRead = new Promise<undefined>((resolve) => {
    cancel = () => {
      resolve(undefined);
    };
  });
  const ready = Promise.race([readBaseline(), cancelledRead]).then<
    "ready" | "cancelled"
  >((snapshot) => {
    if (cancelled || snapshot === undefined) return "cancelled";
    seedSessionQuery(queryClient, session, snapshot);
    return "ready";
  });
  return {
    ready,
    close: () => {
      cancelled = true;
      clearTimeout(retryTimer);
      cancel();
    },
  };
}

export function eventSourceFor(
  fetcher: typeof globalThis.fetch,
): SessionEventSourceConstructor {
  return class HostEventSource {
    readonly #source: InstanceType<typeof EventSourceImplementation>;

    constructor(url: string) {
      this.#source = new EventSourceImplementation(url, {
        fetch: (input: string | URL, init: EventSourceFetchInit) =>
          fetcher(input, init),
      });
    }

    get readyState(): number {
      return this.#source.readyState;
    }

    addEventListener(
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ): void {
      this.#source.addEventListener(type, listener, options);
    }

    close(): void {
      this.#source.close();
    }
  };
}

/** Owns the selected conversation's Agent, client and Parakeet query lifetimes. */
export function createConversationOpeningOwner<
  Session extends ParakeetSession = WireSession,
>(
  options: Readonly<{
    connection: Pick<AppRoot, "capabilities"> & {
      ui: Pick<AppRoot["ui"], "reportAgentSessionSelection">;
    };
    queryClient: QueryClient;
    services: OpeningServices<Session>;
    onPending: (selection: PendingSelection | null) => void;
    onConversation: (conversation: OpenConversation<Session> | null) => void;
    onError: (message: string | ConversationCodeUnavailable | null) => void;
    /** Only the primary conversation is the selection the host shell sees. */
    reportsSelection?: boolean;
    /** How long one open may take before it fails; tests shorten it. */
    openDeadlineMs?: number;
  }>,
) {
  const { connection, queryClient, services } = options;
  const openDeadlineMs = options.openDeadlineMs ?? defaultOpenDeadlineMs;
  let pending: Opening | null = null;
  let current: OpenConversation<Session> | null = null;
  let currentOpening: Opening | null = null;
  let disposed = false;

  const same = (left: PendingSelection | null, right: PendingSelection) =>
    left?.agentId === right.agentId && left.sessionId === right.sessionId;
  const isCurrent = (opening: Opening) => !disposed && pending === opening;

  const select = (
    agentId: string,
    sessionId: string,
    fromOpenRequest = false,
  ) => {
    if (disposed) return;
    const selection = { agentId, sessionId };
    if (same(pending, selection)) return;
    pending?.close();
    pending = null;
    options.onPending(null);
    options.onError(null);
    if (same(current, selection)) return;

    let openedClose: (() => void) | null = null;
    let closed = false;
    let needsRebind = false;
    let rebindTransport: (() => void) | undefined;
    const opening: Opening = {
      ...selection,
      rebind: () => {
        if (closed) return;
        needsRebind = true;
        rebindTransport?.();
      },
      close: () => {
        if (closed) return;
        closed = true;
        openedClose?.();
      },
    };
    pending = opening;
    options.onPending(selection);

    const attempt = async () => {
      const transport = await services.openAgent(connection.capabilities, {
        agentId,
      });
      if (!isCurrent(opening)) {
        await transport.close();
        return;
      }
      let activeTransport = Promise.resolve(transport);
      let rebound = Deferred.makeUnsafe<undefined>();
      const fetch: typeof globalThis.fetch = async (input, init) => {
        if (needsRebind) rebindTransport?.();
        const signal =
          init?.signal ?? (input instanceof Request ? input.signal : undefined);
        for (;;) {
          signal?.throwIfAborted();
          const binding = activeTransport;
          const acquisition = await Effect.runPromise(
            Effect.raceFirst(
              Effect.promise(() => Promise.allSettled([binding])),
              Effect.as(Deferred.await(rebound), undefined),
            ),
            { signal },
          ).catch((cause: unknown) => {
            signal?.throwIfAborted();
            throw cause;
          });
          signal?.throwIfAborted();
          if (acquisition === undefined) continue;
          const [opened] = acquisition;
          // Only acquisition can be superseded. Once dispatched below, a
          // command or file is never replayed against a later binding.
          if (binding !== activeTransport) continue;
          if (opened.status === "rejected") throw opened.reason;
          return opened.value.fetch(input, init);
        }
      };
      let client: OpeningClient<Session>;
      try {
        client = await services.createClient({
          baseUrl: transport.baseUrl,
          eventSource: eventSourceFor(fetch),
          fetch,
        });
      } catch (cause) {
        // Report the loading failure even if remote capability disposal waits.
        void Promise.allSettled([transport.close()]);
        throw cause;
      }
      if (!isCurrent(opening)) {
        await Promise.allSettled([client.close(), transport.close()]);
        return;
      }
      const tracking = trackWork(client.session(sessionId));
      const session = tracking.session;
      rebindTransport = () => {
        needsRebind = false;
        const previous = activeTransport;
        const next = Promise.resolve().then(() =>
          services.openAgent(connection.capabilities, { agentId }),
        );
        activeTransport = next;
        const superseded = rebound;
        rebound = Deferred.makeUnsafe<undefined>();
        Effect.runSync(Deferred.succeed(superseded, undefined));
        // Observe an acquisition failure now; subsequent wire calls still receive
        // that exact rejection. No command or upload is replayed here.
        void next.catch((cause: unknown) => {
          // A later wire call (including the existing stream reconnect) may
          // reacquire a failed binding. Never replay a dispatched operation.
          if (activeTransport === next) needsRebind = true;
          console.error("Chat Session transport rebinding failed", cause);
        });
        void Promise.allSettled([
          previous.then(async (old) => {
            await Promise.allSettled([observation.ready, tracking.settled()]);
            await old.close();
          }),
        ]);
      };
      if (needsRebind) rebindTransport();
      const observation = prepareConversation(queryClient, session);
      openedClose = () => {
        observation.close();
        // Keep this client and its Session identity through a Computer switch;
        // only its fetch binding changes. Closing still waits for accepted work.
        void tracking
          .settled()
          .then(() =>
            Promise.allSettled([
              client.close(),
              activeTransport.then((active) => active.close()),
            ]),
          );
      };
      if ((await observation.ready) === "cancelled" || !isCurrent(opening))
        return;
      if (options.reportsSelection !== false) {
        await connection.ui.reportAgentSessionSelection({
          agentId,
          sessionId,
        });
      }
      if (!isCurrent(opening)) return;

      const conversation = { agentId, sessionId, session };
      const previous = currentOpening;
      pending = null;
      current = conversation;
      currentOpening = opening;
      options.onConversation(conversation);
      options.onPending(null);
      previous?.close();
    };

    void (async () => {
      try {
        await withOpenDeadline(attempt(), openDeadlineMs);
      } catch (cause: unknown) {
        console.error("Chat Session opening failed", cause);
        opening.close();
        if (isCurrent(opening)) {
          pending = null;
          options.onPending(null);
          options.onError(
            cause instanceof ConversationCodeUnavailable
              ? cause
              : `${failureMessage("This conversation couldn't be opened", cause)} ${
                  current
                    ? fromOpenRequest
                      ? "The current conversation remains open."
                      : "The previous conversation remains open."
                    : fromOpenRequest
                      ? "Choose another conversation from the list."
                      : "Try opening it again."
                }`,
          );
        }
      }
    })();
  };

  const clear = () => {
    if (disposed) return;
    const hadSelection = pending !== null || current !== null;
    pending?.close();
    pending = null;
    currentOpening?.close();
    currentOpening = null;
    current = null;
    options.onPending(null);
    options.onConversation(null);
    options.onError(null);
    if (!hadSelection || options.reportsSelection === false) return;
    void connection.ui
      .reportAgentSessionSelection(null)
      .catch((cause: unknown) => {
        console.error("Chat Session selection could not be reported", cause);
        return undefined;
      });
  };

  const close = () => {
    clear();
    disposed = true;
  };

  return {
    select,
    clear,
    close,
    /** Reacquire this scope's handles without replacing its Session or composer. */
    rebind: () => {
      if (disposed) return;
      pending?.rebind();
      currentOpening?.rebind();
    },
  };
}
