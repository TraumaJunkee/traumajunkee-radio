import { describe, expect, test } from "bun:test";

import { matchStations } from "../src/matching.js";
import { sequenceRatio } from "../src/sequence-matcher.js";
import { downloadedStation as station } from "./helpers.js";

describe("MatchingTests", () => {
  const lofi = station("Morrowind Lo-Fi", "abcdefghijk");
  const ambience = station("Morrowind Ambience", "lmnopqrstuv");
  const claude = station("Claude FM", "123456789ab");
  const stations = [lofi, ambience, claude];

  test("exact case insensitive match wins", () => {
    expect(matchStations(stations, "  MORROWIND LO-FI  ")).toEqual([lofi]);
  });

  test("partial query preserves all candidates", () => {
    expect(matchStations(stations, "morrowind")).toEqual([lofi, ambience]);
  });

  test("all query tokens must match", () => {
    expect(matchStations(stations, "lofi morrowind")).toEqual([lofi]);
  });

  test("minor typo matches", () => {
    expect(matchStations(stations, "morowind lo-fi")).toEqual([lofi]);
  });

  test("exact mode does not fall back", () => {
    expect(matchStations(stations, "morrowind", { exact: true })).toEqual([]);
  });

  test("blank or unrelated query returns no candidates", () => {
    expect(matchStations(stations, "")).toEqual([]);
    expect(matchStations(stations, "jazz")).toEqual([]);
  });
});

describe("matching in any script (F2 defect 1)", () => {
  const radio = station("ラジオ", "radiojp_001");
  const tokyo = station("東京 Lo-Fi", "tokyolofi_1");
  const cafe = station("Café Jazz", "cafejazz_01");
  const cyrillic = station("Радио Ночь", "radioru_001");
  const all = [radio, tokyo, cafe, cyrillic];

  test("--exact finds a station whose name has no ASCII letters", () => {
    expect(matchStations(all, "ラジオ", { exact: true })).toEqual([radio]);
  });

  test("a CJK word finds the station that contains it", () => {
    expect(matchStations(all, "東京")).toEqual([tokyo]);
  });

  test("an unaccented query finds an accented name", () => {
    expect(matchStations(all, "cafe")).toEqual([cafe]);
    expect(matchStations(all, "CAFÉ jazz")).toEqual([cafe]);
  });

  test("Cyrillic names match exact, partial and case-folded", () => {
    expect(matchStations(all, "радио ночь", { exact: true })).toEqual([cyrillic]);
    expect(matchStations(all, "ночь")).toEqual([cyrillic]);
  });

  test("a precomposed and a decomposed spelling of the same name are the same name", () => {
    const decomposed = "Café Jazz";
    expect(matchStations(all, decomposed, { exact: true })).toEqual([cafe]);
  });

  test("the exact-name check runs before the empty-query bailout", () => {
    const symbols = station("♪♪♪", "symbols_001");
    // No letters or digits survive normalization, so only the exact tier can find it.
    expect(matchStations([symbols], "♪♪♪")).toEqual([symbols]);
    expect(matchStations([symbols], "♪♪♪", { exact: true })).toEqual([symbols]);
  });

  test("a query of pure punctuation still matches nothing else", () => {
    expect(matchStations(all, "!!!")).toEqual([]);
    expect(matchStations(all, "   ")).toEqual([]);
  });

  test("fuzzy typo matching also works outside ASCII", () => {
    const longName = station("Токио Лофи Радио", "radiotk_001");
    expect(matchStations([longName], "токио лофи радиоо")).toEqual([longName]);
  });
});

describe("sequenceRatio (difflib port)", () => {
  test("matches the ratios Python's SequenceMatcher reports", () => {
    expect(sequenceRatio("abcd", "bcde")).toBeCloseTo(0.75, 10);
    expect(sequenceRatio("", "")).toBe(1);
    expect(sequenceRatio("abc", "")).toBe(0);
    expect(sequenceRatio("morowindlofi", "morrowindlofi")).toBeCloseTo(24 / 25, 10);
    expect(sequenceRatio("cafe", "cafjazz")).toBeCloseTo(6 / 11, 10);
  });
});
