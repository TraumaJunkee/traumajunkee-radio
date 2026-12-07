/**
 * A port of the ratio computation in Python's difflib.SequenceMatcher (no junk function,
 * autojunk on), so fuzzy station matching keeps the same 0.72 threshold semantics.
 */
export function sequenceRatio(first: string, second: string): number {
  const a = Array.from(first);
  const b = Array.from(second);
  const length = a.length + b.length;
  if (length === 0) {
    return 1.0;
  }
  return (2.0 * matchingTotal(a, b)) / length;
}

function matchingTotal(a: string[], b: string[]): number {
  const b2j = new Map<string, number[]>();
  b.forEach((element, index) => {
    const positions = b2j.get(element);
    if (positions) {
      positions.push(index);
    } else {
      b2j.set(element, [index]);
    }
  });
  if (b.length >= 200) {
    const popularThreshold = Math.floor(b.length / 100) + 1;
    for (const [element, positions] of [...b2j]) {
      if (positions.length > popularThreshold) {
        b2j.delete(element);
      }
    }
  }

  const longestMatch = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let bestI = alo;
    let bestJ = blo;
    let bestSize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i += 1) {
      const newJ2len = new Map<number, number>();
      for (const j of b2j.get(a[i] as string) ?? []) {
        if (j < blo) {
          continue;
        }
        if (j >= bhi) {
          break;
        }
        const k = (j2len.get(j - 1) ?? 0) + 1;
        newJ2len.set(j, k);
        if (k > bestSize) {
          bestI = i - k + 1;
          bestJ = j - k + 1;
          bestSize = k;
        }
      }
      j2len = newJ2len;
    }
    while (bestI > alo && bestJ > blo && a[bestI - 1] === b[bestJ - 1]) {
      bestI -= 1;
      bestJ -= 1;
      bestSize += 1;
    }
    while (bestI + bestSize < ahi && bestJ + bestSize < bhi && a[bestI + bestSize] === b[bestJ + bestSize]) {
      bestSize += 1;
    }
    return [bestI, bestJ, bestSize];
  };

  let total = 0;
  const queue: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
  while (queue.length > 0) {
    const [alo, ahi, blo, bhi] = queue.pop() as [number, number, number, number];
    const [i, j, k] = longestMatch(alo, ahi, blo, bhi);
    if (k > 0) {
      total += k;
      if (alo < i && blo < j) {
        queue.push([alo, i, blo, j]);
      }
      if (i + k < ahi && j + k < bhi) {
        queue.push([i + k, ahi, j + k, bhi]);
      }
    }
  }
  return total;
}
