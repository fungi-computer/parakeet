import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import {
  bootCurtainSnapshot,
  claimBootCurtain,
  registerBootCurtainHost,
  subscribeBootCurtain,
} from "./boot-curtain-store.js";
import { ShiitakeAvatar } from "./ShiitakeAvatar.js";

/** Between one step handing the curtain on and the next claiming it. */
const handOffGraceMs = 150;
const fadeMs = 220;
/** The animations the avatar cycles through while it waits. */
const idleCycle = ["thinking", "listening", "processing", "idle"] as const;
const idleCycleMs = 2800;

/**
 * One step of the sign-in to desktop journey claims the curtain with its
 * message for as long as it is mounted, and draws nothing itself. The single
 * `BootCurtainHost` shows the newest claim, so a step handing over to the next
 * changes the copy in place instead of unmounting one curtain and mounting
 * another.
 */
export function BootCurtainMessage({
  message = null,
}: {
  message?: string | null;
}): null {
  useEffect(() => {
    const claim = claimBootCurtain(message);
    return () => {
      claim.release();
    };
  }, [message]);
  return null;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const change = () => {
      setReduced(query.matches);
    };
    query.addEventListener("change", change);
    return () => {
      query.removeEventListener("change", change);
    };
  }, []);
  return reduced;
}

type Line = { id: number; text: string; leaving: boolean };

/**
 * The one full-viewport wait a person sees between signing in and a ready
 * desktop. Mount one host at the app root and never inside a route: it stays
 * mounted, so the avatar is never rebuilt, while steps claim it with
 * `BootCurtainMessage`. The Shiitake mascot follows the pointer with its head
 * and cycles idle animations while it waits; under reduced motion it stays
 * still. The copy crossfades in a fixed-size line, so nothing moves. The
 * curtain lifts only after every claim has ended and no new one arrived within
 * the hand-off grace, so a step handing to the next never shows a gap. Only a
 * state that cannot fail, or one that lifts the curtain on its own error, may
 * claim it: the curtain sits above toasts. `initialMessage` is the copy the
 * document's static first frame already shows, so the host takes over from it
 * without a change. A document whose first frame is not the curtain (a
 * desktop's own menu bar) passes `staticFirstFrame={false}`: the host starts
 * hidden, and `initialMessage` is only the copy of a later wait that has none.
 * A curtain that comes after the first frame fades in over the page it covers.
 */
export function BootCurtainHost({
  initialMessage,
  staticFirstFrame = true,
}: {
  initialMessage?: string;
  staticFirstFrame?: boolean;
}) {
  const snapshot = useSyncExternalStore(
    subscribeBootCurtain,
    bootCurtainSnapshot,
    bootCurtainSnapshot,
  );
  const [hostId, setHostId] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const host = registerBootCurtainHost();
    setHostId(host.id);
    return () => {
      host.leave();
    };
  }, []);
  const drawing = hostId !== undefined && snapshot.host === hostId;

  const staticCurtain = initialMessage !== undefined && staticFirstFrame;
  const [phase, setPhase] = useState<"shown" | "leaving" | "gone">(
    staticCurtain ? "shown" : "gone",
  );
  // The document's own curtain is already there; every later one arrives.
  const [lifted, setLifted] = useState(!staticCurtain);
  const [lines, setLines] = useState<Line[]>(
    staticCurtain ? [{ id: 0, text: initialMessage, leaving: false }] : [],
  );
  const lineId = useRef(1);
  const waiting = snapshot.message;
  const active = snapshot.active;

  const everClaimed = useRef(false);
  useLayoutEffect(() => {
    if (!active) return;
    everClaimed.current = true;
    setPhase("shown");
    // A new wait starts with its own copy. A claim that has none starts from
    // the document's copy rather than an empty line.
    const first = waiting ?? initialMessage;
    if (first !== undefined)
      setLines((current) =>
        current.length > 0
          ? current
          : [{ id: lineId.current++, text: first, leaving: false }],
      );
  }, [active, initialMessage, waiting]);
  useLayoutEffect(() => {
    if (waiting === null) return;
    setLines((current) => {
      const last = current.find((line) => !line.leaving);
      if (last?.text === waiting) return current;
      return [
        ...current.map((line) => ({ ...line, leaving: true })),
        { id: lineId.current++, text: waiting, leaving: false },
      ];
    });
  }, [waiting]);

  useEffect(() => {
    if (!lines.some((line) => line.leaving)) return undefined;
    const timer = setTimeout(() => {
      setLines((current) => current.filter((line) => !line.leaving));
    }, fadeMs);
    return () => {
      clearTimeout(timer);
    };
  }, [lines]);

  const lifting = snapshot.lifting;
  useEffect(() => {
    // The next wait starts from its own copy, not the last step's, and fades
    // in over the page it covers.
    const lift = () => {
      setPhase("gone");
      setLines([]);
      setLifted(true);
    };
    if (active) return undefined;
    if (phase === "shown") {
      // A failed step lifts at once; a page that never claimed the curtain
      // drops it as soon as the first commit's claims have registered.
      if (lifting) {
        lift();
        return undefined;
      }
      const timer = setTimeout(
        () => {
          if (everClaimed.current) setPhase("leaving");
          else lift();
        },
        everClaimed.current ? handOffGraceMs : 0,
      );
      return () => {
        clearTimeout(timer);
      };
    }
    if (phase === "leaving") {
      const timer = setTimeout(lift, fadeMs);
      return () => {
        clearTimeout(timer);
      };
    }
    return undefined;
  }, [active, phase, lifting]);

  const reduced = usePrefersReducedMotion();
  const [ready, setReady] = useState(false);
  const [activityIndex, setActivityIndex] = useState(0);
  const live = useRef<HTMLSpanElement>(null);
  const showing = drawing && phase !== "gone";

  useEffect(() => {
    if (!showing || reduced) return undefined;
    const timer = setInterval(() => {
      setActivityIndex((index) => (index + 1) % idleCycle.length);
    }, idleCycleMs);
    return () => {
      clearInterval(timer);
    };
  }, [showing, reduced]);

  useEffect(() => {
    const target = live.current;
    if (!showing || reduced || target === null) return undefined;
    let frame: number | undefined;
    const move = (event: PointerEvent) => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const box = target.getBoundingClientRect();
        const x = event.clientX - (box.left + box.width / 2);
        const y = event.clientY - (box.top + box.height / 2);
        const reach = Math.max(window.innerWidth, window.innerHeight) / 2;
        target.style.setProperty(
          "--look-x",
          String(Math.max(-1, Math.min(1, x / reach))),
        );
        target.style.setProperty(
          "--look-y",
          String(Math.max(-1, Math.min(1, y / reach))),
        );
      });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => {
      window.removeEventListener("pointermove", move);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [showing, reduced]);

  const avatarState = useMemo(
    () => ({
      activity: reduced ? "thinking" : (idleCycle[activityIndex] ?? "thinking"),
      expression: "normal",
    }),
    [reduced, activityIndex],
  );
  if (!showing) return null;
  return (
    <div
      className="boot-curtain"
      data-boot-curtain=""
      data-arriving={lifted ? "" : undefined}
      data-leaving={phase === "leaving" ? "" : undefined}
      role="status"
      aria-live="polite"
    >
      <span className="boot-curtain-stage">
        <span
          ref={live}
          className="boot-curtain-live"
          data-ready={ready ? "" : undefined}
        >
          <ShiitakeAvatar
            className="boot-curtain-face"
            onState={(state) => {
              setReady(state.status === "ready");
            }}
            state={avatarState}
          />
        </span>
      </span>
      <p className="boot-curtain-copy boot-curtain-lines">
        {lines.map((line) => (
          <span
            key={line.id}
            className="boot-curtain-line"
            data-leaving={line.leaving ? "" : undefined}
            aria-hidden={line.leaving ? "true" : undefined}
          >
            {line.text}
          </span>
        ))}
      </p>
    </div>
  );
}
