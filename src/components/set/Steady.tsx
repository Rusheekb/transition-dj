/** The words of a button that says something else for a moment. The button keeps its size, and what stands beside it its place. */
export function Steady({ usual, now }: { usual: string; now: string | null }) {
  return (
    <span className="steady">
      <span>{usual}</span>
      {now !== null && <span>{now}</span>}
    </span>
  );
}
