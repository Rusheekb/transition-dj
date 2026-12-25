import { camelotHue, keyRelation, shortKeyName, toCamelot, wheelSlots, type MusicalKey } from '../lib/camelot';

const SIZE = 300;
const C = SIZE / 2;

function wedge(n: number, inner: number, outer: number): string {
  // Slot 12 sits at the top, like a clock face.
  const a0 = ((n - 0.5) * 30 - 90) * (Math.PI / 180);
  const a1 = ((n + 0.5) * 30 - 90) * (Math.PI / 180);
  const p = (r: number, a: number) => `${(C + r * Math.cos(a)).toFixed(2)} ${(C + r * Math.sin(a)).toFixed(2)}`;
  return `M ${p(outer, a0)} A ${outer} ${outer} 0 0 1 ${p(outer, a1)} L ${p(inner, a1)} A ${inner} ${inner} 0 0 0 ${p(inner, a0)} Z`;
}

/** The Camelot wheel with the current key lit and every other key shaded by how well it follows. */
export function CamelotWheel({ current }: { current: MusicalKey }) {
  const here = toCamelot(current);
  return (
    <svg className="wheel" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`Camelot wheel. Current key ${here.n}${here.letter}, ${shortKeyName(current)}.`}>
      {wheelSlots().map(({ code, key }) => {
        const relation = keyRelation(current, key);
        const isHere = code.n === here.n && code.letter === here.letter;
        const outerRing = code.letter === 'B';
        const [inner, outer] = outerRing ? [102, 146] : [58, 100];
        const mid = (inner + outer) / 2;
        const angle = (code.n * 30 - 90) * (Math.PI / 180);
        const strength = isHere ? 1 : relation.score;
        const hue = camelotHue(code);
        const lit = strength >= 0.55;
        return (
          <g key={`${code.n}${code.letter}`}>
            <path
              d={wedge(code.n, inner, outer)}
              fill={`hsl(${hue} ${lit ? 72 : 22}% ${lit ? 30 + 26 * strength : 17}%)`}
              stroke={isHere ? '#fff' : '#0d0f1a'}
              strokeWidth={isHere ? 2.5 : 1.5}
            >
              <title>{`${code.n}${code.letter} · ${shortKeyName(key)} · ${isHere ? 'current key' : relation.label}`}</title>
            </path>
            <text
              x={C + mid * Math.cos(angle)}
              y={C + mid * Math.sin(angle) - (outerRing ? 4 : 3)}
              className={`wheel-code ${lit ? 'lit' : ''}`}
              textAnchor="middle"
              dominantBaseline="middle"
            >
              {code.n}
              {code.letter}
            </text>
            <text x={C + mid * Math.cos(angle)} y={C + mid * Math.sin(angle) + (outerRing ? 10 : 9)} className={`wheel-name ${lit ? 'lit' : ''}`} textAnchor="middle" dominantBaseline="middle">
              {shortKeyName(key)}
            </text>
          </g>
        );
      })}
      <text x={C} y={C - 8} className="wheel-centre" textAnchor="middle">
        {here.n}
        {here.letter}
      </text>
      <text x={C} y={C + 14} className="wheel-centre-name" textAnchor="middle">
        {shortKeyName(current)}
      </text>
    </svg>
  );
}
