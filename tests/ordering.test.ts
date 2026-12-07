import { describe, expect, test } from "bun:test";

import { stationMenuOrder } from "../src/ordering.js";
import { downloadedStation as station, stationNames as names } from "./helpers.js";

describe("OrderingTests", () => {
  const old = station("Oblivion Lo-Fi", "aaaaaaaaaaa", { lastPlayedAt: "2026-08-19T09:00:00Z" });
  const recent = station("Morrowind Lo-Fi", "bbbbbbbbbbb", { lastPlayedAt: "2026-08-21T09:00:00Z" });
  const middle = station("Undertale Lo-Fi", "ccccccccccc", { lastPlayedAt: "2026-08-20T09:00:00Z" });
  const never = station("Zelda Radio", "ddddddddddd");
  const alsoNever = station("Claude FM", "eeeeeeeeeee");

  test("most recently played comes first", () => {
    expect(names(stationMenuOrder([old, recent, middle]))).toEqual(["Morrowind Lo-Fi", "Undertale Lo-Fi", "Oblivion Lo-Fi"]);
  });

  test("never played sink below played and sort alphabetically", () => {
    expect(names(stationMenuOrder([never, old, alsoNever, recent]))).toEqual([
      "Morrowind Lo-Fi",
      "Oblivion Lo-Fi",
      "Claude FM",
      "Zelda Radio",
    ]);
  });

  test("controlled station floats to the top", () => {
    const ordered = stationMenuOrder([old, recent, middle], { nowPlayingId: old.youtubeId });
    expect(names(ordered)).toEqual(["Oblivion Lo-Fi", "Morrowind Lo-Fi", "Undertale Lo-Fi"]);
  });

  test("a never played station can still be the controlled one", () => {
    const ordered = stationMenuOrder([recent, never], { nowPlayingId: never.youtubeId });
    expect(names(ordered)).toEqual(["Zelda Radio", "Morrowind Lo-Fi"]);
  });

  test("equal timestamps fall back to name order", () => {
    const first = station("Beta Radio", "fffffffffff", { lastPlayedAt: "2026-08-21T09:00:00Z" });
    const second = station("Alpha Radio", "ggggggggggg", { lastPlayedAt: "2026-08-21T09:00:00Z" });
    expect(names(stationMenuOrder([first, second]))).toEqual(["Alpha Radio", "Beta Radio"]);
  });

  test("empty library orders to nothing", () => {
    expect(stationMenuOrder([])).toEqual([]);
  });

  test("ordering does not mutate the input", () => {
    const stations = [old, recent];
    stationMenuOrder(stations, { nowPlayingId: recent.youtubeId });
    expect(names(stations)).toEqual(["Oblivion Lo-Fi", "Morrowind Lo-Fi"]);
  });
});
