/** Approximates Python's str.casefold: full case folding via an upper/lower round trip (ß -> ss). */
export function casefold(value: string): string {
  return value.toUpperCase().toLowerCase();
}

/** Key under which two station names count as the same name. */
export function nameKey(value: string): string {
  return casefold(value.trim().normalize("NFC"));
}

/** Orders strings by code point, like Python, instead of by UTF-16 code unit. */
export function compareCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left);
  const rightPoints = Array.from(right);
  const shared = Math.min(leftPoints.length, rightPoints.length);
  for (let index = 0; index < shared; index += 1) {
    const difference = (leftPoints[index] as string).codePointAt(0)! - (rightPoints[index] as string).codePointAt(0)!;
    if (difference !== 0) {
      return difference;
    }
  }
  return leftPoints.length - rightPoints.length;
}
