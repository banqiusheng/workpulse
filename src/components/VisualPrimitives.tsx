import React from "react";

const AVATAR_PALETTES = [
  { bg: "#be4312", fg: "#fff7f2" },
  { bg: "#1b5e3a", fg: "#f0fdf4" },
  { bg: "#1e4d6b", fg: "#f0f9ff" },
  { bg: "#8c4f14", fg: "#fffbeb" },
  { bg: "#3d2c22", fg: "#f6ead8" },
  { bg: "#7c2d36", fg: "#fff1f2" },
];

function hashName(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

export function AvatarBadge({
  name,
  size = 36,
}: {
  name: string;
  size?: number;
}) {
  const clean = (name || "员").trim();
  const label = clean.length <= 2 ? clean : clean.slice(-2);
  const pal = AVATAR_PALETTES[hashName(clean) % AVATAR_PALETTES.length];
  return (
    <span
      className="avatar-monogram"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        backgroundColor: pal.bg,
        color: pal.fg,
        fontSize: Math.max(11, Math.round(size * 0.36)),
        borderRadius: Math.round(size * 0.32),
      }}
    >
      {label}
    </span>
  );
}

export function ProgressRing({
  value,
  size = 56,
  strokeWidth = 5.5,
  accentColor = "var(--terra)",
}: {
  value: number;
  size?: number;
  strokeWidth?: number;
  accentColor?: string;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(value)));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (clamped / 100) * circumference;
  const finalColor = clamped >= 100 ? "#16803c" : accentColor;

  return (
    <div
      className="progress-ring-wrap num"
      style={{ width: size, height: size }}
      aria-label={`完成度 ${clamped}%`}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="rgba(23, 24, 28, 0.08)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={finalColor}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span
        className="progress-ring-label"
        style={{ fontSize: Math.max(11, Math.round(size * 0.24)) }}
      >
        {clamped}%
      </span>
    </div>
  );
}

export function RadarChart5D({
  current,
  previous,
}: {
  current: {
    focus: number;
    delivery: number;
    problemSolving: number;
    collaboration: number;
    growth: number;
  };
  previous?: {
    focus: number;
    delivery: number;
    problemSolving: number;
    collaboration: number;
    growth: number;
  } | null;
}) {
  const dims: Array<{ key: keyof typeof current; label: string }> = [
    { key: "focus", label: "目标聚焦度" },
    { key: "delivery", label: "交付兑现力" },
    { key: "problemSolving", label: "问题突破力" },
    { key: "collaboration", label: "协作支撑度" },
    { key: "growth", label: "复盘成长力" },
  ];

  const cx = 150;
  const cy = 142;
  const maxR = 88;

  function pointAt(idx: number, val: number): [number, number] {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / 5;
    const r = (Math.min(100, Math.max(0, val)) / 100) * maxR;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  }

  function polyPoints(scores: typeof current): string {
    return dims
      .map((d, i) => {
        const [x, y] = pointAt(i, scores[d.key]);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }

  return (
    <svg
      viewBox="0 0 300 284"
      style={{ width: "100%", maxWidth: 320, height: "auto", display: "block", margin: "0 auto" }}
      role="img"
      aria-label="五维阶段成长雷达图"
    >
      {[0.25, 0.5, 0.75, 1].map((scale) => (
        <polygon
          key={scale}
          points={dims
            .map((_, i) => {
              const [x, y] = pointAt(i, scale * 100);
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(" ")}
          fill={scale === 1 ? "rgba(236, 238, 242, 0.45)" : "none"}
          stroke="rgba(23, 24, 28, 0.1)"
          strokeWidth={1}
        />
      ))}

      {dims.map((_, i) => {
        const [x, y] = pointAt(i, 100);
        return (
          <line
            key={i}
            x1={cx}
            y1={cy}
            x2={x}
            y2={y}
            stroke="rgba(23, 24, 28, 0.09)"
            strokeWidth={1}
          />
        );
      })}

      {previous && (
        <polygon
          points={polyPoints(previous)}
          fill="rgba(110, 116, 130, 0.12)"
          stroke="#6e7482"
          strokeWidth={1.6}
          strokeDasharray="4 3"
        />
      )}

      <polygon
        points={polyPoints(current)}
        fill="rgba(190, 67, 18, 0.18)"
        stroke="#be4312"
        strokeWidth={2.4}
      />

      {dims.map((d, i) => {
        const [px, py] = pointAt(i, current[d.key]);
        const [lx, ly] = pointAt(i, 124);
        return (
          <React.Fragment key={d.key}>
            <circle cx={px} cy={py} r={4} fill="#be4312" stroke="#ffffff" strokeWidth={1.5} />
            <text
              x={lx}
              y={ly}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#17181c"
              fontSize="11.5"
              fontWeight="700"
            >
              {d.label} {current[d.key]}
            </text>
          </React.Fragment>
        );
      })}
    </svg>
  );
}
