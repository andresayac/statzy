/** One line of a comparison: kept, taken out, or put in. */
export interface DiffLine {
  kind: 'same' | 'removed' | 'added';
  text: string;
}

/** Lines compared at most on each side: past that the table of the longest common part grows too large. */
export const DIFF_MAX_LINES = 2000;

/**
 * The lines of `after` against `before`: what stayed, what went and what came,
 * in order (the longest common part kept). Null when either side is too long to compare.
 */
export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = before.split('\n');
  const b = after.split('\n');
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) return null;
  // Lines both sides start and end with need no table.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const n = midA.length;
  const m = midB.length;
  // longest[i][j]: the longest common part of midA from i and midB from j.
  const longest = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      longest[i]![j] = midA[i] === midB[j] ? longest[i + 1]![j + 1]! + 1 : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }));
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && midA[i] === midB[j]) {
      out.push({ kind: 'same', text: midA[i]! });
      i++;
      j++;
    } else if (i < n && (j === m || longest[i + 1]![j]! >= longest[i]![j + 1]!)) {
      // What went comes before what came in its place.
      out.push({ kind: 'removed', text: midA[i]! });
      i++;
    } else {
      out.push({ kind: 'added', text: midB[j]! });
      j++;
    }
  }
  for (const text of a.slice(endA)) out.push({ kind: 'same', text });
  return out;
}
