import { describe, expect, test } from "bun:test";

import {
  MARQUEE_GAP,
  MARQUEE_TICK_MS,
  displayWidth,
  graphemeWidth,
  marqueeCycleLength,
  marqueeFrame,
  marqueeTick,
  sanitizeLine,
} from "../src/marquee.js";
import { Station } from "../src/models.js";
import { renderPreview } from "../src/preview.js";

const LONG_TITLE = "Morrowind Ambient Music and Rain Sounds for Deep Focus, Reading and Sleeping";

describe("ISC-29: a title longer than the pane scrolls", () => {
  test("two ticks draw different frames", () => {
    expect(LONG_TITLE.length).toBeGreaterThan(30);
    const first = marqueeFrame(LONG_TITLE, 30, 0);
    const second = marqueeFrame(LONG_TITLE, 30, 1);

    expect(first).not.toBe(second);
    // One tick moves the text one character to the left.
    expect(second.slice(0, 29)).toBe(first.slice(1));
  });

  test("the first frame starts with the title, each frame is exactly the pane wide", () => {
    expect(marqueeFrame(LONG_TITLE, 30, 0)).toBe(LONG_TITLE.slice(0, 30));
    for (let tick = 0; tick < 200; tick += 1) {
      expect(displayWidth(marqueeFrame(LONG_TITLE, 30, tick))).toBe(30);
    }
  });

  test("it loops through the gap and comes back to where it started", () => {
    const cycle = marqueeCycleLength(LONG_TITLE, 30);
    expect(cycle).toBe(LONG_TITLE.length + MARQUEE_GAP.length);
    expect(marqueeFrame(LONG_TITLE, 30, cycle)).toBe(marqueeFrame(LONG_TITLE, 30, 0));
    expect(marqueeFrame(LONG_TITLE, 30, cycle * 5 + 7)).toBe(marqueeFrame(LONG_TITLE, 30, 7));
    // Just after the last character of the title, the separator shows, then the title again.
    const wrapped = marqueeFrame(LONG_TITLE, 30, LONG_TITLE.length - 4);
    expect(wrapped).toContain(`${LONG_TITLE.slice(-4)}${MARQUEE_GAP}`);
    expect(marqueeFrame(LONG_TITLE, 30, LONG_TITLE.length + 2)).toContain(`${MARQUEE_GAP.slice(2)}Morr`);
  });

  test("the position comes from the wall clock alone", () => {
    expect(MARQUEE_TICK_MS).toBe(250);
    expect(marqueeTick(0)).toBe(0);
    expect(marqueeTick(249)).toBe(0);
    expect(marqueeTick(250)).toBe(1);
    expect(marqueeTick(1_000_000_000_250)).toBe(4_000_000_001);
    expect(marqueeFrame(LONG_TITLE, 30, marqueeTick(1_000))).toBe(marqueeFrame(LONG_TITLE, 30, marqueeTick(1_249)));
  });

  test("a negative tick still lands inside the cycle", () => {
    expect(displayWidth(marqueeFrame(LONG_TITLE, 30, -3))).toBe(30);
  });
});

describe("ISC-30: a title that fits stays still", () => {
  test("every tick draws the same text, and the text is the title", () => {
    const title = "Short and sweet";
    const frames = new Set(Array.from({ length: 100 }, (_, tick) => marqueeFrame(title, 30, tick)));

    expect([...frames]).toEqual([title]);
    expect(marqueeCycleLength(title, 30)).toBe(0);
  });

  test("a title exactly as wide as the pane does not scroll", () => {
    const title = "x".repeat(30);
    expect(marqueeFrame(title, 30, 0)).toBe(title);
    expect(marqueeFrame(title, 30, 9)).toBe(title);
    expect(marqueeFrame(`${title}y`, 30, 0)).not.toBe(marqueeFrame(`${title}y`, 30, 1));
  });
});

describe("ISC-31: between two marquee ticks only the title line changes", () => {
  const station = Station.downloaded({
    youtubeId: "abcdefghijk",
    name: "Morrowind Lo-Fi",
    canonicalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    audioFilename: "abcdefghijk.webm",
    sourceTitle: LONG_TITLE,
    now: "2026-08-18T18:00:00Z",
  }).withLastPlayed("2026-12-06T22:15:00Z");

  const pane = (nowMs: number): string[] =>
    renderPreview({
      stations: [station],
      runtime: null,
      key: "abcdefghijk",
      columns: 30,
      nowMs,
      audioSize: () => 1_234_567,
      timeZone: "UTC",
    }).split("\n");

  test("every line but the first is identical across many ticks", () => {
    const base = Date.UTC(2026, 11, 7, 18, 0, 0);
    const frames = Array.from({ length: 40 }, (_, index) => pane(base + index * MARQUEE_TICK_MS));

    expect(new Set(frames.map((lines) => lines[0])).size).toBeGreaterThan(1);
    for (const lines of frames) {
      expect(lines.slice(1)).toEqual((frames[0] as string[]).slice(1));
    }
  });

  test("the line that moves is the title, and nothing else is the title", () => {
    const first = pane(0);
    const second = pane(MARQUEE_TICK_MS);

    expect(first[0]).not.toBe(second[0]);
    expect(first[0]).toBe(LONG_TITLE.slice(0, 30));
    expect(first.slice(1).join("\n")).not.toContain(LONG_TITLE.slice(0, 10));
  });

  test("a time-of-day boundary inside the pane's own lines never makes them move", () => {
    // Last played shows a date and a clock time, never an age, so a minute passing is invisible.
    const justAfter = pane(Date.UTC(2026, 11, 7, 18, 0, 59, 999));
    const aMinuteLater = pane(Date.UTC(2026, 11, 7, 18, 1, 0, 0));
    expect(justAfter.slice(1)).toEqual(aMinuteLater.slice(1));
  });
});

describe("width math", () => {
  test("ASCII is one cell per character", () => {
    expect(displayWidth("abc 123")).toBe(7);
    expect(displayWidth("")).toBe(0);
  });

  test("CJK characters are two cells", () => {
    expect(graphemeWidth("ラ")).toBe(2);
    expect(graphemeWidth("東")).toBe(2);
    expect(graphemeWidth("한")).toBe(2);
    expect(displayWidth("ラジオ")).toBe(6);
    expect(displayWidth("東京 Lo-Fi")).toBe(4 + 1 + 5);
  });

  test("a CJK title scrolls without ever splitting a character or overflowing the pane", () => {
    const title = "東京ラジオ深夜放送のための静かな音楽集";
    for (const width of [11, 12]) {
      for (let tick = 0; tick < 60; tick += 1) {
        const frame = marqueeFrame(title, width, tick);
        expect(displayWidth(frame)).toBe(width);
        // Every visible character is whole, or a space that stands in for one that would not fit.
        expect(frame).toMatch(/^[ •　-鿿゠-ヿ]+$/u);
      }
    }
    // An odd pane cannot hold a whole wide character in its last cell, so a space stands in.
    expect(marqueeFrame(title, 11, 0)).toBe("東京ラジオ ");
  });

  test("a combining mark takes no cell and never starts a frame", () => {
    const decomposed = "Café Jazz Live Radio from the old town square";
    expect(displayWidth("Café")).toBe(4);
    expect(graphemeWidth("é")).toBe(1);
    const cycle = marqueeCycleLength(decomposed, 20);
    for (let tick = 0; tick < cycle; tick += 1) {
      const frame = marqueeFrame(decomposed, 20, tick);
      expect(displayWidth(frame)).toBe(20);
      expect(/^\p{M}/u.test(frame)).toBe(false);
    }
  });

  test("emoji are two cells, joined sequences and flags included", () => {
    expect(graphemeWidth("🎵")).toBe(2);
    expect(graphemeWidth("👨‍👩‍👧")).toBe(2);
    expect(graphemeWidth("👍🏽")).toBe(2);
    expect(graphemeWidth("🇯🇵")).toBe(2);
    expect(graphemeWidth("❤️")).toBe(2);
    expect(displayWidth("🎵 lo-fi")).toBe(2 + 1 + 5);
  });

  test("a zero-width joiner on its own takes no room", () => {
    expect(graphemeWidth("‍")).toBe(0);
  });
});

describe("untrusted titles", () => {
  test("escape sequences, newlines and bidirectional overrides cannot reach the terminal", () => {
    const hostile = "Radio\u001b[2J\u001b]0;pwned\u0007\nline two‮reversed⁦x";
    const clean = sanitizeLine(hostile);

    expect(clean).not.toMatch(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/);
    expect(clean).toBe("Radio [2J ]0;pwned line tworeversedx");
    expect(marqueeFrame(hostile, 80, 0)).toBe(clean);
  });
});
