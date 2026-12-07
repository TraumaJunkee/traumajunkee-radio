/**
 * The scrolling title in the menu's info pane.
 *
 * The preview command that draws the pane is a fresh process on every refresh, so it keeps
 * no state: the scroll position is a pure function of the wall clock. `marqueeTick(now)`
 * names the current step and `marqueeFrame(title, width, tick)` cuts the visible window out
 * of the title run into a gap and back around to its own start.
 */

/** How long one marquee step lasts, and how often the menu asks fzf to redraw the pane. */
export const MARQUEE_TICK_MS = 250;

/** Between the end of the title and its next start, so the wrap-around reads as a loop. */
export const MARQUEE_GAP = "   •   ";

export function marqueeTick(nowMs: number): number {
  return Math.floor(nowMs / MARQUEE_TICK_MS);
}

/**
 * Makes untrusted text safe to print inside a terminal pane. YouTube titles can carry
 * escape sequences, newlines and bidirectional overrides; each becomes a plain space or
 * disappears.
 */
export function sanitizeLine(text: string): string {
  return text
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/[‪-‮⁦-⁩]/g, "")
    .trim();
}

const CELL_RANGES_WIDE: ReadonlyArray<readonly [number, number]> = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0x33ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x1b000, 0x1b2ff],
  [0x20000, 0x3fffd],
];

const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
const EMOJI_PRESENTATION = /^\p{Emoji_Presentation}$/u;
const PICTOGRAPHIC = /^\p{Extended_Pictographic}$/u;

/** Terminal cells one code point takes: 0 for marks and joiners, 2 for CJK and emoji, else 1. */
function codePointWidth(codePoint: number): number {
  if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint < 0xa0)) {
    return 0;
  }
  const character = String.fromCodePoint(codePoint);
  if (ZERO_WIDTH.test(character)) {
    return 0;
  }
  if (EMOJI_PRESENTATION.test(character)) {
    return 2;
  }
  for (const [low, high] of CELL_RANGES_WIDE) {
    if (codePoint >= low && codePoint <= high) {
      return 2;
    }
  }
  return 1;
}

/**
 * Cells one grapheme cluster takes. A base letter with combining marks is one cell, a CJK
 * character or an emoji (including joined sequences and skin tones) is two, and a cluster
 * of nothing but zero-width characters is none.
 */
export function graphemeWidth(cluster: string): number {
  let width = 0;
  let pictographic = false;
  let emojiSelector = false;
  for (const character of cluster) {
    const codePoint = character.codePointAt(0) as number;
    width = Math.max(width, codePointWidth(codePoint));
    pictographic ||= PICTOGRAPHIC.test(character);
    emojiSelector ||= codePoint === 0xfe0f;
  }
  return pictographic && emojiSelector ? 2 : width;
}

interface Unit {
  text: string;
  width: number;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function units(text: string): Unit[] {
  return Array.from(segmenter.segment(text), (part) => ({
    text: part.segment,
    width: graphemeWidth(part.segment),
  }));
}

/** Width of `text` in terminal cells. */
export function displayWidth(text: string): number {
  return units(text).reduce((sum, unit) => sum + unit.width, 0);
}

/**
 * The window of `title` shown at step `tick`, exactly `width` cells wide.
 *
 * A title that fits is returned as it is and never moves. A longer one scrolls left one
 * character per tick, looping through MARQUEE_GAP, so `tick` and `tick + cycle length`
 * draw the same frame. A double-width character that would straddle the right edge is
 * replaced by a space instead of being cut in half.
 */
export function marqueeFrame(title: string, width: number, tick: number): string {
  const clean = sanitizeLine(title);
  const titleUnits = units(clean);
  const titleWidth = titleUnits.reduce((sum, unit) => sum + unit.width, 0);
  if (width < 1 || titleWidth <= width) {
    return clean;
  }
  const cycle = [...titleUnits, ...units(MARQUEE_GAP)];
  const start = ((tick % cycle.length) + cycle.length) % cycle.length;
  let frame = "";
  let used = 0;
  for (let step = 0; step < cycle.length && used < width; step += 1) {
    const unit = cycle[(start + step) % cycle.length] as Unit;
    if (used + unit.width > width) {
      break;
    }
    frame += unit.text;
    used += unit.width;
  }
  return frame + " ".repeat(width - used);
}

/** How many ticks one full loop of `title` takes at `width`; 0 for a title that does not scroll. */
export function marqueeCycleLength(title: string, width: number): number {
  const clean = sanitizeLine(title);
  if (width < 1 || displayWidth(clean) <= width) {
    return 0;
  }
  return units(clean).length + units(MARQUEE_GAP).length;
}
