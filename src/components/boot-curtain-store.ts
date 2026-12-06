/**
 * The boot curtain's shared state. Every step of the sign-in to desktop
 * journey (the Hub's routes, its Suspense fallbacks, the desktop shell) claims
 * the curtain with its message; one host draws it. The store lives on
 * `window`, so the Hub's bundle and a shell
 * bundle loaded into the same document share one curtain rather than each
 * drawing their own.
 */

type Claim = { message: string | null };

export type Snapshot = {
  /** Whether any step is waiting on the curtain. */
  readonly active: boolean;
  /** The newest message any waiting step set, or null when none has one. */
  readonly message: string | null;
  /** The one host allowed to draw: the first that registered. */
  readonly host: number | undefined;
  /** A failure screen is up: the curtain must not cover it. */
  readonly suppressed: boolean;
  /** The last step ended in failure: lift at once, with no hand-off wait. */
  readonly lifting: boolean;
};

type Store = {
  claims: Claim[];
  hosts: number[];
  nextHost: number;
  suppressions: number;
  lifting: boolean;
  snapshot: Snapshot;
  listeners: Set<() => void>;
};

declare global {
  /**
   * The one store a document shares across every bundle that draws a curtain.
   * The name carries the store's shape version: a bundle with another shape
   * uses its own store instead of corrupting this one.
   */
  var fungiBootCurtainStore_v1: Store | undefined;
}

function store(): Store {
  globalThis.fungiBootCurtainStore_v1 ??= {
    claims: [],
    hosts: [],
    nextHost: 1,
    suppressions: 0,
    lifting: false,
    snapshot: {
      active: false,
      message: null,
      host: undefined,
      suppressed: false,
      lifting: false,
    },
    listeners: new Set(),
  };
  return globalThis.fungiBootCurtainStore_v1;
}

function publish(current: Store): void {
  const message =
    current.claims
      .map((claim) => claim.message)
      .filter((copy) => copy !== null)
      .at(-1) ?? null;
  const active = current.claims.length > 0;
  const host = current.hosts[0];
  const suppressed = current.suppressions > 0;
  const lifting = current.lifting && !active;
  if (
    active === current.snapshot.active &&
    message === current.snapshot.message &&
    host === current.snapshot.host &&
    suppressed === current.snapshot.suppressed &&
    lifting === current.snapshot.lifting
  )
    return;
  current.snapshot = { active, message, host, suppressed, lifting };
  for (const listener of current.listeners) listener();
}

export function subscribeBootCurtain(listener: () => void): () => void {
  const current = store();
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
  };
}

export function bootCurtainSnapshot(): Snapshot {
  return store().snapshot;
}

/**
 * Claim the curtain until `release`. A null message keeps whatever copy is showing, for a
 * Suspense fallback that only holds the curtain while the next step loads.
 */
export function claimBootCurtain(message: string | null) {
  const current = store();
  const claim: Claim = { message };
  current.lifting = false;
  current.claims.push(claim);
  publish(current);
  return {
    release() {
      current.claims = current.claims.filter((entry) => entry !== claim);
      publish(current);
    },
  };
}

/** Register a host; the first registered draws the curtain, the rest stand by. */
export function registerBootCurtainHost() {
  const current = store();
  const id = current.nextHost++;
  current.hosts.push(id);
  publish(current);
  return {
    id,
    leave() {
      current.hosts = current.hosts.filter((entry) => entry !== id);
      publish(current);
    },
  };
}

/**
 * Lift the curtain at once when the step that held it ends in failure, so the
 * cause shows without a hand-off wait. Call it before the step lets go.
 */
export function liftBootCurtain(): void {
  const current = store();
  current.lifting = true;
  publish(current);
}

/**
 * A failure screen holds this while it is up: the one curtain draws nothing, so
 * no step's claim (including one from a separate bundle) can cover the failure.
 */
export function suppressBootCurtain() {
  const current = store();
  current.suppressions++;
  publish(current);
  return {
    release() {
      current.suppressions--;
      publish(current);
    },
  };
}
