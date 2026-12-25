import type { ReactNode } from 'react';
import { camelotHue, camelotLabel, shortKeyName, toCamelot, type MusicalKey } from '../lib/camelot';

/** A key shown as its Camelot code, in that slot's colour on the wheel. */
export function KeyChip({ musicalKey, withName = false }: { musicalKey: MusicalKey; withName?: boolean }) {
  const hue = camelotHue(toCamelot(musicalKey));
  return (
    <span className="key-chip" style={{ '--hue': hue } as React.CSSProperties} title={`${shortKeyName(musicalKey)} · ${camelotLabel(musicalKey)}`}>
      {camelotLabel(musicalKey)}
      {withName && <span className="key-chip-name">{shortKeyName(musicalKey)}</span>}
    </span>
  );
}

/** Ten-segment energy meter. */
export function EnergyMeter({ level, deck }: { level: number; deck?: 'A' | 'B' }) {
  return (
    <span className={`energy ${deck ? `energy-${deck.toLowerCase()}` : ''}`} role="img" aria-label={`Energy ${level} of 10`}>
      {Array.from({ length: 10 }, (_, i) => (
        <i key={i} className={i < level ? 'on' : ''} />
      ))}
    </span>
  );
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: { value: T; label: string; hint?: string }[];
  onChange: (value: T) => void;
}

export function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={o.value === value ? 'on' : ''} aria-pressed={o.value === value} title={o.hint} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Readout({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="readout">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
