import type { ReactNode } from 'react';

/** Small signs drawn as shapes, because as text some phones turn them into coloured pictures. */

const line = { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const;

const SHAPES = {
  play: <path d="M5.5 3.2v13.6L17 10z" fill="currentColor" />,
  stop: <rect x="4.5" y="4.5" width="11" height="11" rx="1.6" fill="currentColor" />,
  check: <path d="M4 10.5l4 4 8-9" {...line} />,
  cross: <path d="M5 5l10 10M15 5L5 15" {...line} />,
  left: <path d="M16 10H4m5-5l-5 5 5 5" {...line} />,
  right: <path d="M4 10h12m-5-5l5 5-5 5" {...line} />,
  down: <path d="M10 4v12m-5-5l5 5 5-5" {...line} />,
  up: <path d="M10 16V4M5 9l5-5 5 5" {...line} />,
  grip: (
    <g fill="currentColor">
      {[5, 10, 15].flatMap((y) => [7, 13].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.5" />))}
    </g>
  ),
  more: (
    <g fill="currentColor">
      {[4, 10, 16].map((x) => (
        <circle key={x} cx={x} cy="10" r="1.7" />
      ))}
    </g>
  ),
  undo: <path d="M4 8h8a4 4 0 010 8H8M7.5 4L4 8l3.5 4" {...line} />,
  redo: <path d="M16 8H8a4 4 0 000 8h4M12.5 4L16 8l-3.5 4" {...line} />,
  out: <path d="M11 4h5v5M16 4l-7 7M8 5H5a1 1 0 00-1 1v9a1 1 0 001 1h9a1 1 0 001-1v-3" {...line} />,
  open: <path d="M7 4l6 6-6 6" {...line} />,
  note: <path d="M8 15V5l8-1.6v9.8M8 15a2.2 2.2 0 11-2.2-2.2A2.2 2.2 0 018 15zm8-1.8A2.2 2.2 0 1113.8 11 2.2 2.2 0 0116 13.2z" {...line} strokeWidth={1.6} />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof SHAPES;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg className="icon" viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" focusable="false">
      {SHAPES[name]}
    </svg>
  );
}
