import type {
  BrainLevel,
  CostLevel,
} from "@fungi.computer/shiitake/model-list";
import { useId } from "react";

const ink =
  "light-dark(var(--stipe-sketch-ink, #242c28), var(--stipe-art-cream, #fff4de))";
const coral = "var(--stipe-art-coral, #ff6558)";
const hollow = "var(--color-base-100, light-dark(#ffffff, #1e1e2e))";
// The dark that parts foil from coral, and the pale rim of the foil brain.
const night = "#1d0b33";
const rim = "light-dark(#1d0b33, #f3dcff)";
// The holder card's foil, in order.
const foil = [
  "#ff5fc4",
  "#a87bff",
  "#5fe6ff",
  "#d9c2ff",
  "#ffa45c",
  "#ff5fc4",
  "#8b6cff",
  "#5fe6ff",
];

// Coin tops, bottom coin first, in the 64-unit mark box.
const coinTops = {
  1: [28.5],
  2: [33.5, 23.5],
  3: [38.5, 28.5, 18.5],
} satisfies Record<CostLevel, readonly number[]>;
const coinStyle = {
  fill: "var(--stipe-art-yellow, #ffd05d)",
  stroke: "var(--stipe-art-ink, #242c28)",
  strokeWidth: 4,
  strokeLinejoin: "round",
} as const;

// Light and Full are eight lobes, Giga and Ultra giga a larger ten. An ink halo
// under the lobes draws the outline.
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
const gigaLobes = [
  [14, 33, 9],
  [18, 20, 9],
  [29, 13.5, 8.5],
  [41, 15, 8.5],
  [49, 25, 8.5],
  [50, 38, 8.5],
  [41, 48, 8.5],
  [28, 49, 8.5],
  [17, 44, 8],
  [32, 31, 17],
] as const;
// Where Giga's foil begins to fill the middle.
const wave = "M-4 34c8-5 13 4 21 0s13-4 20 0 14 3 31-1";

function Lobes({
  of = lobes,
  grow,
  fill,
}: Readonly<{
  of?: readonly (readonly [number, number, number])[];
  grow: number;
  fill?: string;
}>) {
  return of.map(([x, y, r]) => (
    <circle
      key={`${String(x)},${String(y)}`}
      cx={x}
      cy={y}
      r={r + grow}
      style={fill === undefined ? undefined : { fill }}
    />
  ));
}

function Line({
  d,
  width,
  color,
}: Readonly<{ d: string; width: number; color: string }>) {
  return (
    <path
      d={d}
      style={{
        fill: "none",
        stroke: color,
        strokeWidth: width,
        strokeLinecap: "round",
        strokeLinejoin: "round",
      }}
    />
  );
}

/** A foil gradient across a box, and the clip that cuts it to the giga brain. */
function Foil({ id, grow }: Readonly<{ id: string; grow: number }>) {
  return (
    <defs>
      <linearGradient
        id={`${id}f`}
        x1={6}
        y1={4}
        x2={58}
        y2={60}
        gradientUnits="userSpaceOnUse"
      >
        {foil.map((color, index) => (
          <stop
            // The colours repeat; their place is their identity.
            key={index}
            offset={index / (foil.length - 1)}
            stopColor={color}
          />
        ))}
      </linearGradient>
      <clipPath id={`${id}c`}>
        <Lobes of={gigaLobes} grow={grow} />
      </clipPath>
    </defs>
  );
}

const frame = {
  viewBox: "0 0 64 64",
  width: 16,
  height: 16,
  "aria-hidden": true,
  className: "shrink-0",
} as const;

/** A stack of one, two or three coins. */
export function CostMark({ level }: Readonly<{ level: CostLevel }>) {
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

/** Light: a third full. Full: all coral. */
function CoralBrain({ id, full }: Readonly<{ id: string; full: boolean }>) {
  return (
    <>
      {full ? null : (
        <clipPath id={id}>
          <rect x={0} y={35} width={64} height={40} />
        </clipPath>
      )}
      <g transform="rotate(-5 32 32) translate(0 4)">
        <Lobes grow={4.5} fill={ink} />
        <Lobes grow={0} fill={full ? coral : hollow} />
        {full ? null : (
          <g clipPath={`url(#${id})`}>
            <Lobes grow={0} fill={coral} />
          </g>
        )}
        <Line
          d="M33 9c-4 6 4 10-1 16s3 10-1 17"
          width={full ? 3.4 : 3.2}
          color={ink}
        />
      </g>
    </>
  );
}

/** Giga: a foil rim round a coral crown, the lower half foil. It never moves. */
function GigaBrain({ id }: Readonly<{ id: string }>) {
  return (
    <>
      <Foil id={id} grow={1} />
      <clipPath id={`${id}i`}>
        <rect x={11} width={42} height={64} />
      </clipPath>
      <clipPath id={`${id}t`}>
        <path d={`${wave}V-4H-4Z`} />
      </clipPath>
      <Lobes of={gigaLobes} grow={5} fill={ink} />
      <g clipPath={`url(#${id}c)`}>
        <rect width={64} height={64} fill={`url(#${id}f)`} />
        <g clipPath={`url(#${id}t)`}>
          <g transform="translate(32 31) scale(.74) translate(-32 -31)">
            <Lobes of={gigaLobes} grow={4} fill={night} />
            <Lobes of={gigaLobes} grow={0} fill={coral} />
          </g>
        </g>
      </g>
      <g clipPath={`url(#${id}i)`}>
        <Line d={wave} width={3.6} color={night} />
      </g>
      <Line d="M32 17c-4 4 3 6 0 11" width={3.6} color={night} />
    </>
  );
}

/** Ultra giga: all foil with a star, and a sheen the picker can run. */
function UltraBrain({ id }: Readonly<{ id: string }>) {
  return (
    <>
      <Foil id={id} grow={1.5} />
      <Lobes of={gigaLobes} grow={5} fill={rim} />
      <g clipPath={`url(#${id}c)`}>
        <rect width={64} height={64} fill={`url(#${id}f)`} />
        {/* Hidden at rest; styles.css slides it on a live picker row. */}
        <g className="parakeet-brain-sheen" opacity={0} fill="#fff">
          <path d="M-6-8H9L-9 72h-15z" opacity={0.75} />
          <path d="M15-8h5L2 72h-5z" opacity={0.5} />
        </g>
      </g>
      <Line d="M32 12c-4 7 4 12-1 19s3 11 0 19" width={4.4} color={night} />
      <path
        d="M49 0l3.48 11.02L63.5 14.5l-11.02 3.48L49 29l-3.48-11.02L34.5 14.5l11.02-3.48z"
        style={{
          fill: "#fff",
          stroke: night,
          strokeWidth: 5,
          strokeLinejoin: "round",
          paintOrder: "stroke",
        }}
      />
    </>
  );
}

/** The model's brain: Light, Full, Giga or Ultra giga, in one 16px box. */
export function BrainMark({ level }: Readonly<{ level: BrainLevel }>) {
  const id = useId();
  return (
    <svg {...frame} className="shrink-0 overflow-visible" data-brain={level}>
      {level === 4 ? (
        <UltraBrain id={id} />
      ) : level === 3 ? (
        <GigaBrain id={id} />
      ) : (
        <CoralBrain id={id} full={level === 2} />
      )}
    </svg>
  );
}
