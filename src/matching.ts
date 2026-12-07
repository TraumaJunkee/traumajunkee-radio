import type { Station } from "./models.js";
import { sequenceRatio } from "./sequence-matcher.js";
import { casefold, nameKey } from "./text.js";

const COMBINING_MARKS = /\p{M}/gu;
const WORD = /[\p{L}\p{N}]+/gu;

/**
 * Words of a value in any script: case folded, decomposed (NFKD) so accents drop away,
 * then split on anything that is not a letter or a number.
 */
function words(value: string): string[] {
  const folded = casefold(value).normalize("NFKD").replace(COMBINING_MARKS, "");
  return folded.match(WORD) ?? [];
}

function normalized(value: string): string {
  return words(value).join(" ");
}

/**
 * Three tiers, first non-empty tier wins: exact name, then partial words, then a typo
 * tolerant ratio. `exact` stops after the first tier.
 */
export function matchStations(stations: readonly Station[], query: string, options: { exact?: boolean } = {}): Station[] {
  const exact = options.exact ?? false;
  const wantedKey = nameKey(query);
  const exactMatches = stations.filter((station) => nameKey(station.name) === wantedKey);
  if (exactMatches.length > 0 || exact) {
    return exactMatches;
  }

  const normalizedQuery = normalized(query);
  if (!normalizedQuery) {
    return [];
  }

  const queryWords = words(query);
  const compactQuery = queryWords.join("");
  const partialMatches = stations.filter((station) => {
    const normalizedName = normalized(station.name);
    const compactName = normalizedName.replaceAll(" ", "");
    return normalizedName.includes(normalizedQuery) || queryWords.every((word) => compactName.includes(word));
  });
  if (partialMatches.length > 0) {
    return partialMatches;
  }

  return stations.filter((station) => sequenceRatio(compactQuery, words(station.name).join("")) >= 0.72);
}
