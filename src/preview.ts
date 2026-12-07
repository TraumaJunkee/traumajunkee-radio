import { rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { Output } from "./io.js";
import { PANE_STILL_MARKER } from "./fzf-control.js";
import { marqueeCycleLength, marqueeFrame, marqueeTick, sanitizeLine } from "./marquee.js";
import { YOUTUBE_ID_RE, type RuntimeState, type Station } from "./models.js";
import { AppPaths } from "./paths.js";
import { RuntimeStore, StationStore } from "./storage.js";

/** What highlighting each non-station row in the main menu shows. One line each. */
export const ACTION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  playback: "Pause, resume, start over or stop the station that is playing.",
  add: "Save a YouTube video or livestream as a new station.",
  rename: "Pick a saved station and give it a new name.",
  delete: "Pick a saved station and delete it along with its downloaded audio.",
  quit: "Close the menu. The station keeps playing in the background.",
};

function field(label: string, value: string): string {
  return `${label}: ${value}`;
}

/** Decimal units, like Finder: 1234567 is "1.2 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1000) {
    return `${bytes} B`;
  }
  const units = ["kB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = "B";
  for (const next of units) {
    if (value < 1000) {
      break;
    }
    value /= 1000;
    unit = next;
  }
  return `${value.toFixed(1)} ${unit}`;
}

interface Parts {
  year: number;
  month: string;
  day: number;
  hour: string;
  minute: string;
}

function partsIn(date: Date, timeZone: string | undefined): Parts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const values = new Map(formatter.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    year: Number(values.get("year")),
    month: values.get("month") ?? "",
    day: Number(values.get("day")),
    hour: (values.get("hour") ?? "00").padStart(2, "0"),
    minute: (values.get("minute") ?? "00").padStart(2, "0"),
  };
}

function monthNumber(month: string): number {
  return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].indexOf(month);
}

/**
 * "today 14:03", "yesterday 21:40", "Dec 3 09:12", or "Dec 3 2025 09:12", in local time.
 * Only the calendar date and clock time of the play appear, never an age in minutes, so
 * the line stays the same from one marquee tick to the next.
 */
export function formatLastPlayed(iso: string | null, now: Date, timeZone?: string): string {
  if (iso === null) {
    return "never";
  }
  const played = new Date(iso);
  if (Number.isNaN(played.getTime())) {
    return "unknown";
  }
  const then = partsIn(played, timeZone);
  const today = partsIn(now, timeZone);
  const dayNumber = (parts: Parts): number => Date.UTC(parts.year, monthNumber(parts.month), parts.day) / 86_400_000;
  const clock = `${then.hour}:${then.minute}`;
  const daysAgo = dayNumber(today) - dayNumber(then);
  if (daysAgo === 0) {
    return `today ${clock}`;
  }
  if (daysAgo === 1) {
    return `yesterday ${clock}`;
  }
  return then.year === today.year
    ? `${then.month} ${then.day} ${clock}`
    : `${then.month} ${then.day} ${then.year} ${clock}`;
}

function stateOf(station: Station, runtime: RuntimeState | null): string | null {
  if (runtime === null || runtime.youtube_id !== station.youtubeId) {
    return null;
  }
  return runtime.state === "paused" ? "paused" : runtime.state === "starting" ? "starting" : "playing";
}

export interface PreviewInput {
  stations: readonly Station[];
  runtime: RuntimeState | null;
  /** The highlighted row's key: a YouTube ID for a station, an action name otherwise. */
  key: string;
  /** Pane width in cells. Null means the title is shown whole and does not scroll. */
  columns: number | null;
  nowMs: number;
  /** Size in bytes of a downloaded station's audio, or null when the file is gone. */
  audioSize: (station: Station) => number | null;
  timeZone?: string;
}

function headingOf(station: Station): string {
  return sanitizeLine(station.sourceTitle) || sanitizeLine(station.name);
}

/** Whether the pane for `key` has a title that scrolls, so it needs redrawing as time passes. */
export function paneScrolls(input: Pick<PreviewInput, "stations" | "key" | "columns">): boolean {
  if (input.columns === null || !YOUTUBE_ID_RE.test(input.key)) {
    return false;
  }
  const station = input.stations.find((candidate) => candidate.youtubeId === input.key);
  return station !== undefined && marqueeCycleLength(headingOf(station), input.columns) > 0;
}

/**
 * The text of the info pane for one highlighted row, ending in a newline. Pure: the same
 * input gives the same text, and two inputs that differ only in `nowMs` differ only on the
 * title line.
 */
export function renderPreview(input: PreviewInput): string {
  const description = ACTION_DESCRIPTIONS[input.key];
  if (description !== undefined) {
    return `${description}\n`;
  }
  const station = YOUTUBE_ID_RE.test(input.key)
    ? input.stations.find((candidate) => candidate.youtubeId === input.key)
    : undefined;
  if (station === undefined) {
    return YOUTUBE_ID_RE.test(input.key) ? "This station is no longer saved.\n" : "";
  }
  const heading = headingOf(station);
  const title = input.columns === null ? heading : marqueeFrame(heading, input.columns, marqueeTick(input.nowMs));
  const lines = [title, ""];
  lines.push(
    field("Kind", station.kind === "live" ? `live stream (${station.liveStatus})` : "downloaded"),
  );
  const state = stateOf(station, input.runtime);
  if (state !== null) {
    lines.push(field("Status", state));
  }
  lines.push(field("Last played", formatLastPlayed(station.lastPlayedAt, new Date(input.nowMs), input.timeZone)));
  lines.push(field("Link", `youtu.be/${station.youtubeId}`));
  if (station.kind === "downloaded") {
    const size = input.audioSize(station);
    lines.push(field("Size", size === null ? "audio file missing" : formatSize(size)));
  }
  return `${lines.join("\n")}\n`;
}

function paneColumns(environ: Readonly<Record<string, string | undefined>>): number | null {
  // fzf exports FZF_SOCK only while its control socket is up. Without it nothing redraws
  // the pane, so a scrolled title would freeze half read: show it whole instead.
  if (!environ["FZF_SOCK"]) {
    return null;
  }
  const columns = Number(environ["FZF_PREVIEW_COLUMNS"]);
  return Number.isInteger(columns) && columns > 0 ? columns : null;
}

/**
 * The hidden `__preview KEY` command fzf runs for the highlighted row. It only reads: it
 * creates no directory and takes no lock, and a problem is printed into the pane rather
 * than failing, because fzf would show the failure as pane content anyway.
 */
export function runPreviewCommand(
  args: readonly string[],
  environ: Readonly<Record<string, string | undefined>>,
  stdout: Output,
  nowMs: number = Date.now(),
): number {
  const key = args[0] ?? "";
  try {
    const paths = AppPaths.fromEnvironment(environ);
    const needsStations = YOUTUBE_ID_RE.test(key);
    const stations = needsStations ? new StationStore(paths).list() : [];
    let runtime: RuntimeState | null = null;
    if (needsStations) {
      try {
        runtime = new RuntimeStore(paths).read();
      } catch {
        runtime = null;
      }
    }
    const columns = paneColumns(environ);
    stdout.write(
      renderPreview({
        stations,
        runtime,
        key,
        columns,
        nowMs,
        audioSize: (station) => audioSize(paths, station),
      }),
    );
    if (columns !== null) {
      markPaneState(environ["FZF_SOCK"] as string, !paneScrolls({ stations, key, columns }));
    }
  } catch (error) {
    stdout.write(`Preview unavailable: ${sanitizeLine((error as Error).message)}\n`);
  }
  return 0;
}

function audioSize(paths: AppPaths, station: Station): number | null {
  if (station.audioFilename === null) {
    return null;
  }
  try {
    const stats = statSync(paths.resolveAudio(station.audioFilename));
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/** Tells the menu's ticker whether the pane is still. Best effort: a failure only costs redraws. */
function markPaneState(socketPath: string, still: boolean): void {
  const marker = path.join(path.dirname(socketPath), PANE_STILL_MARKER);
  try {
    if (still) {
      writeFileSync(marker, "", { mode: 0o600 });
    } else {
      rmSync(marker, { force: true });
    }
  } catch {
    // The directory may already be gone: the menu has closed.
  }
}
