import type { MarkLevel } from "@fungi.computer/shiitake/model-list";
import { useId } from "react";

const ink =
  "light-dark(var(--stipe-sketch-ink, #242c28), var(--stipe-art-cream, #fff4de))";
const coral = "var(--stipe-art-coral, #ff6558)";
const hollow = "var(--color-base-100, light-dark(#ffffff, #1e1e2e))";

// Coin tops, bottom coin first, in the 64-unit mark box.
const coinTops = {
  1: [28.5],
  2: [33.5, 23.5],
  3: [38.5, 28.5, 18.5],
} satisfies Record<MarkLevel, readonly number[]>;
const coinStyle = {
  fill: "var(--stipe-art-yellow, #ffd05d)",
  stroke: "var(--stipe-art-ink, #242c28)",
  strokeWidth: 4,
  strokeLinejoin: "round",
} as const;

// The brain is eight lobes; an ink halo under them draws its outline.
const lobes = [
  [17, 33, 11],
  [23, 21, 10.5],
  [33, 16, 10.5],
  [43, 21, 10.5],
  [47, 33, 11],
  [24, 42, 9],
  [40, 42, 9],
  [32, 32, 12],
] as const;

function Lobes({ grow, fill }: Readonly<{ grow: number; fill: string }>) {
  return lobes.map(([x, y, r]) => (
    <circle
      key={`${String(x)},${String(y)}`}
      cx={x}
      cy={y}
      r={r + grow}
      style={{ fill }}
    />
  ));
}

const frame = {
  viewBox: "0 0 64 64",
  width: 16,
  height: 16,
  "aria-hidden": true,
  className: "shrink-0",
} as const;

/** A stack of one, two or three coins. */
export function CostMark({ level }: Readonly<{ level: MarkLevel }>) {
  return (
    <svg {...frame}>
      {coinTops[level].map((y) => (
        <g key={y}>
          <path style={coinStyle} d={`M9 ${String(y)}v7a23 8 0 0 0 46 0v-7`} />
          <ellipse cx={32} cy={y} rx={23} ry={8} style={coinStyle} />
        </g>
      ))}
    </svg>
  );
}

/** The Charge brain: hollow, half full, then completely full. */
export function SmartsMark({ level }: Readonly<{ level: MarkLevel }>) {
  const half = useId();
  return (
    <svg {...frame}>
      {level === 2 ? (
        <clipPath id={half}>
          <rect x={0} y={31} width={64} height={40} />
        </clipPath>
      ) : null}
      <g transform="rotate(-5 32 32) translate(0 4)">
        <Lobes grow={4.5} fill={ink} />
        <Lobes grow={0} fill={level === 3 ? coral : hollow} />
        {level === 2 ? (
          <g clipPath={`url(#${half})`}>
            <Lobes grow={0} fill={coral} />
          </g>
        ) : null}
        <path
          d="M33 9c-4 6 4 10-1 16s3 10-1 17"
          style={{
            fill: "none",
            stroke: ink,
            strokeWidth: 3.2,
            strokeLinecap: "round",
          }}
        />
      </g>
    </svg>
  );
}
