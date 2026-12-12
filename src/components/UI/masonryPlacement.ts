type Score = [height: number, spread: number];
type Step = { column: number; previous?: Step };
type Beam = {
  bottoms: number[];
  beforeLast: number[];
  score: Score;
  step?: Step;
};

export const nextTop = (bottom: number, gap: number) => bottom > 0 ? bottom + gap : 0;

// Only column bottoms matter during lookahead. Never construct a cell or copy
// the preceding rows for a hypothetical placement.
export function greedyScore(bottoms: number[], heights: number[], start: number, gap: number, bulk: boolean): Score {
  const ends = bottoms.slice();
  for (let i = start; i < heights.length; i++) {
    let min = Infinity;
    let col = -1;
    for (let j = 0; j < ends.length; j++) {
      const h = ends[j];
      if (h < min && (!bulk || Number.isFinite(h))) {
        min = h;
        col = j;
      }
    }
    if (col < 0) col = bulk ? 0 : ends.indexOf(Infinity);
    if (col < 0) throw new TypeError("No valid masonry column");
    ends[col] = nextTop(ends[col], gap) + heights[i];
  }
  const valid = ends.filter(n => bulk ? Number.isFinite(n) : !Number.isNaN(n));
  const max = Math.max(...valid);
  return valid.length ? [max, max - Math.min(...valid)] : [0, 0];
}

// Replacing the current bottom with the previous one, its rank is the number
// of other columns strictly above it. Equal heights share the first rank.
function canPlace(beam: Beam, column: number) {
  const previous = beam.beforeLast[column];
  if (!(previous > 0) || beam.bottoms.length === 1) return true;
  let taller = 0;
  for (let i = 0; i < beam.bottoms.length; i++) {
    if (Number.isNaN(beam.bottoms[i])) {
      const ranks = beam.bottoms.slice();
      ranks[column] = previous;
      return ranks.sort((a, b) => b - a).indexOf(previous) >= Math.ceil(ranks.length / 2);
    }
    if (i !== column && beam.bottoms[i] > previous) taller++;
  }
  return taller >= Math.ceil(beam.bottoms.length / 2);
}

function selectBeams(candidates: Beam[], bulk: boolean) {
  candidates.sort((a, b) => a.score[0] !== b.score[0]
    ? a.score[0] - b.score[0] : a.score[1] - b.score[1]);
  if (bulk) return candidates.slice(0, 50);

  // The library keeps at most two beams per approximate height and last column.
  const counts = new Map<string, number>();
  const selected: Beam[] = [];
  for (const beam of candidates) {
    const key = beam.bottoms.map(h => Math.round(h / 64)).join(",") + "|" + beam.step?.column;
    const count = counts.get(key) ?? 0;
    if (count === 2) continue;
    counts.set(key, count + 1);
    selected.push(beam);
    if (selected.length === 50) break;
  }
  return selected;
}

export function chooseColumns(heights: number[], columns: number, gap: number, bulk: boolean): number[] {
  const empty = Array<number>(columns).fill(0);
  const finite = heights.every(Number.isFinite);
  if (columns === 1 && finite) return heights.map(() => 0);
  let beams: Beam[] = [{ bottoms: empty, beforeLast: empty, score: greedyScore(empty, heights, 0, gap, bulk) }];

  for (let i = 0; i < heights.length; i++) {
    const candidates: Beam[] = [];
    // At a given depth, permutations of the same bottoms have the same greedy
    // score. Reuse only the score, preserving candidate order and tie breaking.
    const scores = new Map<string, Score>();
    const place = (beam: Beam, column: number) => {
      const top = nextTop(beam.bottoms[column], gap);
      const bottoms = beam.bottoms.slice();
      bottoms[column] = top + heights[i];
      const beforeLast = beam.beforeLast.slice();
      beforeLast[column] = top > 0 ? top - gap : 0;
      let score = beam.score;
      if (!finite || beam.bottoms[column] !== Math.min(...beam.bottoms)) {
        const key = finite ? bottoms.slice().sort((a, b) => a - b).join(",") : bottoms.join(",");
        score = scores.get(key) ?? greedyScore(bottoms, heights, i + 1, gap, bulk);
        scores.set(key, score);
      }
      candidates.push({ bottoms, beforeLast, score, step: { column, previous: beam.step } });
    };

    for (const beam of beams) {
      for (let col = 0; col < columns; col++) {
        if (canPlace(beam, col)) place(beam, col);
      }
    }
    if (!candidates.length) {
      const first = beams[0];
      const usable = first.bottoms.filter(n => bulk ? Number.isFinite(n) : !Number.isNaN(n));
      place(first, first.bottoms.indexOf(usable.length ? Math.min(...usable) : 0));
    }
    beams = selectBeams(candidates, bulk);
  }

  const result: number[] = [];
  for (let step = beams[0].step; step; step = step.previous) result.push(step.column);
  return result.reverse();
}
