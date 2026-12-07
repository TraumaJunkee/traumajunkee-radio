import type { Station } from "./models.js";
import { casefold, compareCodePoints } from "./text.js";

/**
 * Order stations the way the interactive menu presents them.
 *
 * The controlled station comes first, then the most recently played, then stations that
 * have never been played, alphabetically. Timestamps are fixed-width UTC strings, so
 * comparing them as text sorts them chronologically.
 */
export function stationMenuOrder(
  stations: readonly Station[],
  options: { nowPlayingId?: string | null } = {},
): Station[] {
  const nowPlayingId = options.nowPlayingId ?? null;
  const byName = (left: Station, right: Station): number =>
    compareCodePoints(casefold(left.name), casefold(right.name));
  const played = stations.filter((station) => station.lastPlayedAt).sort(byName);
  played.sort((left, right) => compareCodePoints(right.lastPlayedAt ?? "", left.lastPlayedAt ?? ""));
  const neverPlayed = stations.filter((station) => !station.lastPlayedAt).sort(byName);
  const ordered = [...played, ...neverPlayed];
  if (nowPlayingId !== null) {
    ordered.sort(
      (left, right) =>
        Number(left.youtubeId !== nowPlayingId) - Number(right.youtubeId !== nowPlayingId),
    );
  }
  return ordered;
}
