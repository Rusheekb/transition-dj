import { GRADE_NAME, type PairFit } from '../../lib/pair';
import { strength } from '../../set/words';

/** How well two songs go together by the numbers: four bars and a word, so that colour is never the only sign. */
export function FitMark({ fit }: { fit: PairFit | null }) {
  if (!fit) return <span className="fit fit-unknown">Not known yet</span>;
  const n = strength(fit);
  return (
    <span className={`fit fit-${fit.grade}`}>
      <span className="fit-bars" aria-hidden="true">
        {[1, 2, 3, 4].map((i) => (
          <i key={i} className={i <= n ? 'on' : ''} />
        ))}
      </span>
      {GRADE_NAME[fit.grade]}
    </span>
  );
}
