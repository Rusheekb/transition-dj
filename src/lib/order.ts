/**
 * Putting a pile of songs into an order.
 *
 * Every song has to follow another, so this is a travelling-salesman problem
 * with a direction (A into B is not B into A) and a shape: the energy should
 * follow an arc, not only change smoothly. A few dozen songs are far too many
 * to try every order, so this anneals: start from a sensible greedy order, make
 * thousands of small random changes, and keep the ones that help. The random
 * numbers are seeded, so the same songs always come out in the same order.
 */

export type ArcId = 'build' | 'peak' | 'waves' | 'steady' | 'wind-down';

export const ARC_NAME: Record<ArcId, string> = {
  build: 'Build up',
  peak: 'Build, peak, release',
  waves: 'Waves',
  steady: 'Keep it level',
  'wind-down': 'Wind down',
};

/** Where the energy should be at a position through the set (0–1), from 0 (lowest) to 1 (highest). */
export function arcTarget(arc: ArcId, x: number): number {
  switch (arc) {
    case 'build':
      return 0.1 + 0.9 * x;
    case 'peak':
      // Climbs to a peak in the last quarter, then eases off a little. Sets that people
      // have played end well above where they started.
      return x < 0.8 ? 0.1 + 0.9 * Math.sin(((x / 0.8) * Math.PI) / 2) : 1 - 0.3 * ((x - 0.8) / 0.2);
    case 'waves':
      // Three swells on a rising floor.
      return 0.2 + 0.4 * x + 0.35 * (0.5 - 0.5 * Math.cos(x * 6 * Math.PI));
    case 'steady':
      return 0.5; // no shape at all: `orderSet` keeps the steps between songs small instead
    case 'wind-down':
      return 1 - 0.9 * x;
  }
}

export interface OrderInput {
  /** Number of songs. */
  n: number;
  /** 0–1: how good the transition from song i into song j is. */
  fit: (i: number, j: number) => number;
  /** 1–10. */
  energy: number[];
  /** Two songs with the same non-empty group (an artist) are kept apart where possible. */
  group?: string[];
  arc: ArcId;
  /** Pairs that must stay next to each other, in this order. */
  locked?: [number, number][];
  /** Song that must open or close the set. */
  first?: number | null;
  last?: number | null;
}

export interface OrderResult {
  order: number[];
  /** Mean fit of the neighbouring pairs, 0–1. */
  meanFit: number;
}

/** How much the energy arc matters against the quality of the transitions. */
const ARC_WEIGHT = 0.55;
/** A bad transition hurts more than a good one helps, so the worst pair is what a set is remembered for. */
const pairCost = (fit: number): number => {
  const miss = 1 - Math.min(1, Math.max(0, fit));
  return miss + 1.2 * miss * miss;
};

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Chain locked pairs into blocks that move as one. Pairs that contradict an earlier one are ignored. */
function buildBlocks(n: number, locked: [number, number][]): number[][] {
  const next = new Map<number, number>();
  const prev = new Map<number, number>();
  for (const [a, b] of locked) {
    if (a === b || a < 0 || b < 0 || a >= n || b >= n || next.has(a) || prev.has(b)) continue;
    // Refuse a pair that would close a loop.
    let end = b;
    while (next.has(end)) end = next.get(end)!;
    if (end === a) continue;
    next.set(a, b);
    prev.set(b, a);
  }
  const blocks: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (prev.has(i)) continue;
    const block = [i];
    for (let k = i; next.has(k); ) {
      k = next.get(k)!;
      block.push(k);
    }
    blocks.push(block);
  }
  return blocks;
}

export function orderSet(input: OrderInput): OrderResult {
  const { n, arc } = input;
  const fits = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if (i !== j) fits[i * n + j] = input.fit(i, j);
  const mean = (order: number[]) => {
    if (order.length < 2) return 1;
    let s = 0;
    for (let k = 1; k < order.length; k++) s += fits[order[k - 1] * n + order[k]];
    return s / (order.length - 1);
  };
  if (n < 2) return { order: Array.from({ length: n }, (_, i) => i), meanFit: 1 };

  const costs = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) costs[i] = pairCost(fits[i]);
  if (input.group) {
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) if (i !== j && input.group[i] && input.group[i] === input.group[j]) costs[i * n + j] += 0.5;
  }

  if (arc === 'steady') {
    // A flat target cannot tell one order from another, whatever the songs. What makes a set level is small steps.
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) if (i !== j) costs[i * n + j] += 0.12 * Math.max(0, Math.abs(input.energy[j] - input.energy[i]) - 1);
  }

  // Energy relative to this pile of songs: the arc spans whatever range they have.
  const lowest = Math.min(...input.energy);
  const highest = Math.max(...input.energy);
  const range = highest - lowest;
  const level = input.energy.map((e) => (range > 0 ? (e - lowest) / range : 0.5));
  // Songs of similar energy leave little to shape, so the arc should not fight over noise.
  const arcWeight = ARC_WEIGHT * Math.min(1, range / 3);
  const target = Array.from({ length: n }, (_, k) => arcTarget(arc, n > 1 ? k / (n - 1) : 0));

  const blocks = buildBlocks(n, input.locked ?? []);
  const blockOf = new Int32Array(n);
  blocks.forEach((b, i) => b.forEach((s) => (blockOf[s] = i)));
  // A pinned opener has to sit at the front of its block, and a pinned closer at the end of its own.
  const head = input.first != null && blocks[blockOf[input.first]]?.[0] === input.first ? blockOf[input.first] : -1;
  let tail = input.last != null && blocks[blockOf[input.last]]?.at(-1) === input.last ? blockOf[input.last] : -1;
  if (tail === head && blocks.length > 1) tail = -1;

  const total = (sequence: number[]): number => {
    let cost = 0;
    let before = -1;
    let k = 0;
    for (const b of sequence) {
      for (const song of blocks[b]) {
        if (before >= 0) cost += costs[before * n + song];
        const miss = level[song] - target[k];
        cost += arcWeight * 4 * miss * miss;
        before = song;
        k++;
      }
    }
    return cost;
  };

  const middle = blocks.map((_, i) => i).filter((i) => i !== head && i !== tail);
  const assemble = (mid: number[]) => [...(head >= 0 ? [head] : []), ...mid, ...(tail >= 0 ? [tail] : [])];

  /** Always take the block that adds least, given where the arc wants to be. */
  const greedy = (start: number | null): number[] => {
    const left = new Set(middle);
    const mid: number[] = [];
    let before = head >= 0 ? blocks[head].at(-1)! : -1;
    let k = head >= 0 ? blocks[head].length : 0;
    if (start !== null) {
      mid.push(start);
      left.delete(start);
      before = blocks[start].at(-1)!;
      k += blocks[start].length;
    }
    while (left.size) {
      let best = -1;
      let bestCost = Infinity;
      for (const b of left) {
        const miss = level[blocks[b][0]] - target[Math.min(n - 1, k)];
        const c = (before >= 0 ? costs[before * n + blocks[b][0]] : 0) + arcWeight * 4 * miss * miss;
        if (c < bestCost) {
          bestCost = c;
          best = b;
        }
      }
      mid.push(best);
      left.delete(best);
      before = blocks[best].at(-1)!;
      k += blocks[best].length;
    }
    return mid;
  };

  const m = middle.length;
  let best = greedy(null);
  let bestCost = total(assemble(best));
  const rand = random(0x5e7 + n);
  if (m > 1) {
    // Several restarts from different openers: annealing gets stuck, and this is cheap.
    const starts: (number | null)[] = [null];
    const openers = [...middle].sort((x, y) => Math.abs(level[blocks[x][0]] - target[0]) - Math.abs(level[blocks[y][0]] - target[0]));
    for (const o of openers.slice(0, 3)) if (head < 0) starts.push(o);
    const rounds = Math.min(24000, 600 * m);
    for (const start of starts) {
      let current = greedy(start);
      let cost = total(assemble(current));
      if (cost < bestCost) {
        best = current;
        bestCost = cost;
      }
      const hot = 0.6;
      const cold = 0.004;
      for (let r = 0; r < rounds; r++) {
        const temperature = hot * Math.pow(cold / hot, r / rounds);
        const i = Math.floor(rand() * m);
        let j = Math.floor(rand() * (m - 1));
        if (j >= i) j++;
        const lo = Math.min(i, j);
        const hi = Math.max(i, j);
        const kind = rand();
        let candidate: number[];
        if (kind < 0.35) {
          candidate = current.slice();
          [candidate[i], candidate[j]] = [candidate[j], candidate[i]];
        } else if (kind < 0.8) {
          // Lift a run of one to three and set it down elsewhere.
          const length = Math.min(1 + Math.floor(rand() * 3), m - 1);
          const from = Math.min(i, m - length);
          const run = current.slice(from, from + length);
          const rest = [...current.slice(0, from), ...current.slice(from + length)];
          const at = Math.floor(rand() * (rest.length + 1));
          candidate = [...rest.slice(0, at), ...run, ...rest.slice(at)];
        } else {
          candidate = [...current.slice(0, lo), ...current.slice(lo, hi + 1).reverse(), ...current.slice(hi + 1)];
        }
        const c = total(assemble(candidate));
        if (c <= cost || rand() < Math.exp((cost - c) / temperature)) {
          current = candidate;
          cost = c;
          if (c < bestCost - 1e-9) {
            best = candidate;
            bestCost = c;
          }
        }
      }
    }
  }

  const order = assemble(best).flatMap((b) => blocks[b]);
  return { order, meanFit: mean(order) };
}
