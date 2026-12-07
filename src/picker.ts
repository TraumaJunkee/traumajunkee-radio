import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";

import { DependencyError, DuplicateStationError, TraumajunkeeRadioError, UsageError } from "./errors.js";
import { PANE_STILL_MARKER, startPreviewTicker, type ActionPoster, type Ticker } from "./fzf-control.js";
import type { LineInput, Output } from "./io.js";
import { MARQUEE_TICK_MS } from "./marquee.js";
import type { PlaybackStatus, Station } from "./models.js";
import { stationMenuOrder } from "./ordering.js";
import { findExecutable, runProcess, type RunResult } from "./process.js";
import type { RadioService } from "./app.js";

export const PAUSE_KEY = "ctrl-o";
export const RESTART_KEY = "ctrl-r";
export const STOP_KEY = "ctrl-s";
export const PLAYBACK_KEYS: readonly string[] = [PAUSE_KEY, RESTART_KEY, STOP_KEY];

export const NAVIGATION_HINT = "arrows move  ·  type to search  ·  enter selects  ·  esc quits";
export const ACCELERATOR_HINT = `${PAUSE_KEY} pause or resume  ·  ${RESTART_KEY} start over  ·  ${STOP_KEY} stop`;

export interface PickerItem {
  kind: string;
  key: string;
  label: string;
}

export function pickerItem(kind: string, key: string, label: string): PickerItem {
  return { kind, key, label };
}

export function pickerRow(item: PickerItem): string {
  return `${item.kind}\t${item.key}\t${item.label}\n`;
}

/**
 * One picker outcome. `item` is the highlighted row and `key` is the accelerator the user
 * pressed, empty for a plain selection. An accelerator pressed while nothing matches the
 * typed query arrives with no item.
 */
export interface PickerResult {
  item: PickerItem | null;
  key: string;
}

export interface SelectOptions {
  header?: string | null;
  expect?: readonly string[];
  /** Show the info pane for the highlighted row and bind right-click to play or pause. */
  preview?: boolean;
}

export interface Picker {
  select(items: readonly PickerItem[], prompt: string, options?: SelectOptions): Promise<PickerResult | null>;
}

/** Runs fzf. The seam tests replace: receives the full command line and the rows for stdin. */
export type FzfRunner = (command: readonly string[], input: string) => Promise<RunResult>;

const defaultRunner: FzfRunner = (command, input) => {
  const [executable, ...args] = command as [string, ...string[]];
  return runProcess(executable, args, { input });
};


/** Where the info pane's helper commands live: this program, started again by fzf. */
export interface PreviewSupport {
  /** The command that runs this CLI as an argument array, for example [node, cli.js]. */
  selfCommand: readonly string[];
  /** The cache directory. fzf's control socket is made inside a private directory under it. */
  cacheDir: string;
  /** How often the pane is redrawn. Defaults to the marquee tick. */
  tickMs?: number;
  /** Test seam: replaces the HTTP call to fzf's socket. */
  post?: ActionPoster;
}

/** The info pane is `PREVIEW_PERCENT` of the terminal wide, and hidden below `PREVIEW_MIN_COLUMNS` columns. */
export const PREVIEW_PERCENT = 35;
export const PREVIEW_MIN_COLUMNS = 80;
export const PREVIEW_WINDOW = `right,${PREVIEW_PERCENT}%,wrap,border-left`;
/**
 * fzf's own `<N(hidden)` threshold compares N with the preview window's width, not the
 * terminal's, and at these percentages that width does not change between 79 and 80
 * columns, so it cannot express "narrower than 80 columns". This binding does, on start and
 * on every resize. $FZF_COLUMNS is the terminal width minus the 4 columns taken by
 * `--border` (measured on fzf 0.75: an 80 column terminal reports 76).
 */
export const PREVIEW_FRAME_COLUMNS = 4;
export const PREVIEW_VISIBILITY_BINDING =
  `start,resize:transform:[ "$FZF_COLUMNS" -lt ${PREVIEW_MIN_COLUMNS - PREVIEW_FRAME_COLUMNS} ] && echo hide-preview || echo show-preview`;

/** macOS limits a unix socket path to 103 bytes; leave a little room. */
const MAX_SOCKET_PATH_BYTES = 100;

/** Quotes one word for the shell that fzf runs its --preview and execute commands in. */
export function shellQuote(word: string): string {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}

interface Control {
  /** The unix socket path fzf is told to listen on, or null when one could not be made safely. */
  socketPath: string | null;
  /** Stops the ticker and removes the socket directory. Idempotent; safe from an exit handler. */
  close(): void;
  /** Starts redrawing the pane. Call right before fzf starts. */
  startTicking(): void;
}

function openControl(support: PreviewSupport): Control {
  let directory: string | null = null;
  let socketPath: string | null = null;
  try {
    mkdirSync(support.cacheDir, { recursive: true, mode: 0o700 });
    // A private directory of our own: its 0700 mode holds even if the cache directory
    // itself was created looser, so no other user can reach fzf's action socket.
    directory = mkdtempSync(path.join(support.cacheDir, "fzf-"));
    chmodSync(directory, 0o700);
    const candidate = path.join(directory, "fzf.sock");
    if (Buffer.byteLength(candidate) <= MAX_SOCKET_PATH_BYTES) {
      socketPath = candidate;
    }
  } catch {
    socketPath = null;
  }
  if (socketPath === null && directory !== null) {
    rmSync(directory, { recursive: true, force: true });
    directory = null;
  }
  let ticker: Ticker | null = null;
  let closed = false;
  const close = (): void => {
    if (closed) {
      return;
    }
    closed = true;
    ticker?.stop();
    process.removeListener("exit", close);
    process.removeListener("SIGTERM", onSignal);
    process.removeListener("SIGHUP", onSignal);
    if (directory !== null) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        // Nothing more can be done from an exit path.
      }
    }
  };
  const onSignal = (signal: NodeJS.Signals): void => {
    close();
    // Our handler replaced the default; with it gone, re-raising ends the process as usual.
    process.kill(process.pid, signal);
  };
  process.once("exit", close);
  process.once("SIGTERM", onSignal);
  process.once("SIGHUP", onSignal);
  return {
    socketPath,
    close,
    startTicking(): void {
      if (socketPath !== null && ticker === null && !closed) {
        ticker = startPreviewTicker(socketPath, {
          intervalMs: support.tickMs ?? MARQUEE_TICK_MS,
          apiKey: process.env["FZF_API_KEY"],
          skip: () => directory !== null && existsSync(path.join(directory, PANE_STILL_MARKER)),
          ...(support.post ? { post: support.post } : {}),
        });
      }
    },
  };
}

/** The fzf flags that add the info pane and the right-click binding. */
export function previewFlags(support: PreviewSupport, socketPath: string | null, accelerators: boolean): string[] {
  const self = support.selfCommand.map(shellQuote).join(" ");
  const clickFlags = accelerators ? "--accelerators " : "";
  const flags = [
    // A right-click reloads the rows. --track keeps the cursor on the row it was on, wherever
    // the reload moves it, and rows are identified by their second field, the key.
    "--track",
    "--id-nth=2",
    `--preview=${self} __preview {2}`,
    `--preview-window=${PREVIEW_WINDOW}`,
    `--bind=${PREVIEW_VISIBILITY_BINDING}`,
    // The colon form takes the rest of the value as the command, so no quoting of ) or , is needed.
    // The command is backgrounded so fzf stays responsive while a station starts.
    `--bind=right-click:execute-silent:${self} __click ${clickFlags}{1} {2} >/dev/null 2>&1 </dev/null &`,
  ];
  if (socketPath !== null) {
    flags.push(`--listen=${socketPath}`);
  }
  return flags;
}

export class FzfPicker implements Picker {
  private readonly executable: string | null;
  private readonly runner: FzfRunner;
  private readonly preview: PreviewSupport | null;

  constructor(options: { executable?: string; runner?: FzfRunner; preview?: PreviewSupport } = {}) {
    this.executable = options.executable ?? null;
    this.runner = options.runner ?? defaultRunner;
    this.preview = options.preview ?? null;
  }

  private resolvedExecutable(): string {
    if (this.executable !== null) {
      return this.executable;
    }
    const resolved = findExecutable("fzf");
    if (resolved === null) {
      throw new DependencyError("fzf is not installed; run: brew install fzf");
    }
    return resolved;
  }

  async select(items: readonly PickerItem[], prompt: string, options: SelectOptions = {}): Promise<PickerResult | null> {
    const choices = [...items];
    if (choices.length === 0) {
      return null;
    }
    const rows = choices.map(pickerRow).join("");
    const command = [
      this.resolvedExecutable(),
      "--height=80%",
      "--layout=reverse",
      "--border",
      "--no-multi",
      "--delimiter=\\t",
      "--with-nth=3..",
      `--prompt=${prompt}`,
    ];
    if (options.header) {
      command.push(`--header=${options.header}`, "--header-first");
    }
    const expected = (options.expect ?? []).filter((key) => key);
    if (expected.length > 0) {
      command.push(`--expect=${expected.join(",")}`);
    }
    const control = options.preview && this.preview !== null ? openControl(this.preview) : null;
    const reloadable = control !== null && control.socketPath !== null;
    let completed: RunResult;
    try {
      if (control !== null && this.preview !== null) {
        command.push(...previewFlags(this.preview, control.socketPath, expected.length > 0));
        control.startTicking();
      }
      completed = await this.runner(command, rows);
    } catch (error) {
      throw new DependencyError(`Could not start fzf: ${(error as Error).message}`);
    } finally {
      // Every way out of the menu passes here: a choice, Esc, ctrl-c in fzf, a failure.
      control?.close();
    }
    const output = completed.stdout.replace(/\n+$/, "");
    const lines = output ? output.split("\n") : [];
    let pressed = "";
    if (expected.length > 0) {
      pressed = lines.length > 0 ? (lines.shift() as string).trim() : "";
      if (!expected.includes(pressed)) {
        pressed = "";
      }
    }
    if (completed.status === 1 || completed.status === 130) {
      // fzf exits 1 when the typed query matches nothing, yet it still reports an
      // accelerator the user pressed. Honor the key rather than reading it as a cancel.
      if (pressed) {
        return { item: null, key: pressed };
      }
      return null;
    }
    if (completed.status !== 0) {
      const diagnostic = completed.stderr.trim() || `fzf exited ${completed.status ?? completed.signal}`;
      throw new DependencyError(`Station picker failed: ${diagnostic}`);
    }

    const row = lines[0] ?? "";
    if (!row) {
      if (pressed) {
        return { item: null, key: pressed };
      }
      throw new DependencyError("fzf returned an invalid station selection");
    }
    const firstTab = row.indexOf("\t");
    const secondTab = firstTab === -1 ? -1 : row.indexOf("\t", firstTab + 1);
    if (secondTab === -1) {
      throw new DependencyError("fzf returned an invalid station selection");
    }
    const kind = row.slice(0, firstTab);
    const key = row.slice(firstTab + 1, secondTab);
    let selected = choices.find((item) => item.kind === kind && item.key === key);
    if (selected === undefined && reloadable) {
      // The rows were reloaded under fzf's feet after a right-click, so the choice may be a
      // row this call never listed (the Playback controls row that a click made appear).
      selected = pickerItem(kind, key, row.slice(secondTab + 1));
    }
    if (selected === undefined) {
      throw new DependencyError("fzf returned an unknown station selection");
    }
    return { item: selected, key: pressed };
  }
}

export async function selectStation(
  stations: readonly Station[],
  picker: Picker,
  options: { prompt?: string; header?: string | null } = {},
): Promise<Station | null> {
  const byId = new Map(stations.map((station) => [station.youtubeId, station]));
  const result = await picker.select(
    stations.map((station) => pickerItem("station", station.youtubeId, station.name)),
    options.prompt ?? "Station> ",
    { header: options.header ?? null },
  );
  if (result === null || result.item === null) {
    return null;
  }
  return byId.get(result.item.key) ?? null;
}

async function prompt(label: string, input: LineInput, output: Output): Promise<string> {
  output.write(label);
  const value = await input.readLine();
  if (value === "") {
    return "";
  }
  return value.replace(/[\r\n]+$/, "");
}

async function requiredPrompt(label: string, input: LineInput, output: Output): Promise<string> {
  const value = (await prompt(label, input, output)).trim();
  if (!value) {
    throw new UsageError(`A value is required for ${label.replace(/[: ]+$/, "")}`);
  }
  return value;
}

export interface SessionIo {
  stdin: LineInput;
  stdout: Output;
  stderr: Output;
}

export async function runAdd(
  service: RadioService,
  picker: Picker,
  io: Pick<SessionIo, "stdin" | "stdout">,
  options: { url?: string | null; name?: string | null } = {},
): Promise<number> {
  const sourceUrl = options.url || (await requiredPrompt("YouTube URL: ", io.stdin, io.stdout));
  const stationName = options.name || (await requiredPrompt("Station name: ", io.stdin, io.stdout));
  let result;
  try {
    result = await service.add(sourceUrl, stationName);
  } catch (error) {
    if (!(error instanceof DuplicateStationError)) {
      throw error;
    }
    io.stdout.write(`Already saved as: ${error.station.name}\n`);
    const choice = await picker.select(
      [
        pickerItem("duplicate", "play", "Play existing station"),
        pickerItem("duplicate", "rename", "Rename existing station"),
        pickerItem("duplicate", "cancel", "Cancel"),
      ],
      "Already saved> ",
    );
    if (choice === null || choice.item === null || choice.item.key === "cancel") {
      return 0;
    }
    if (choice.item.key === "play") {
      await service.play(error.station.name, { exact: true });
      io.stdout.write(`Playing: ${error.station.name}\n`);
      return 0;
    }
    const newName = await requiredPrompt("New station name: ", io.stdin, io.stdout);
    const renamed = await service.rename(error.station.name, newName, { exact: true });
    io.stdout.write(`Renamed: ${renamed.name}\n`);
    return 0;
  }
  io.stdout.write(`Saved: ${result.station.name}\n`);
  return 0;
}

async function runRename(
  service: RadioService,
  stations: readonly Station[],
  picker: Picker,
  io: Pick<SessionIo, "stdin" | "stdout">,
): Promise<number> {
  const station = await selectStation(stations, picker, { prompt: "Rename> " });
  if (station === null) {
    return 0;
  }
  const newName = await requiredPrompt("New station name: ", io.stdin, io.stdout);
  const renamed = await service.rename(station.name, newName, { exact: true });
  io.stdout.write(`Renamed: ${renamed.name}\n`);
  return 0;
}

async function runDelete(
  service: RadioService,
  stations: readonly Station[],
  picker: Picker,
  io: Pick<SessionIo, "stdin" | "stdout">,
): Promise<number> {
  const station = await selectStation(stations, picker, { prompt: "Delete> " });
  if (station === null) {
    return 0;
  }
  const confirmation = await prompt(`Delete '${station.name}' and its audio? [y/N]: `, io.stdin, io.stdout);
  const answer = confirmation.trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") {
    io.stdout.write("Deletion cancelled.\n");
    return 0;
  }
  const deleted = await service.delete(station.name, { exact: true });
  io.stdout.write(`Deleted: ${deleted.name}\n`);
  return 0;
}

/**
 * Build the playback submenu for the current state. Start over is offered for downloaded
 * stations only. A livestream is a stream to join, not media with a remembered position.
 */
export function playbackItems(playback: PlaybackStatus): PickerItem[] {
  const items: PickerItem[] = [
    playback.paused ? pickerItem("playback", "resume", "Resume") : pickerItem("playback", "pause", "Pause"),
  ];
  if (playback.kind === "downloaded") {
    items.push(pickerItem("playback", "restart", "Start over"));
  }
  items.push(pickerItem("playback", "stop", "Stop"));
  items.push(pickerItem("playback", "back", "Back"));
  return items;
}

async function applyPlaybackAction(service: RadioService, action: string, stdout: Output): Promise<void> {
  if (action === "pause") {
    stdout.write(`Paused: ${(await service.pause()).stationName}\n`);
  } else if (action === "resume") {
    stdout.write(`Resumed: ${(await service.resume()).stationName}\n`);
  } else if (action === "restart") {
    stdout.write(`Started over: ${(await service.restart()).stationName}\n`);
  } else if (action === "stop") {
    await service.stop();
    stdout.write("Stopped\n");
  } else {
    throw new UsageError(`Unknown playback action: ${action}`);
  }
}

async function runPlayback(service: RadioService, picker: Picker, stdout: Output, stderr: Output): Promise<void> {
  const playback = await service.status();
  if (playback.state === "stopped") {
    stderr.write("Nothing is playing.\n");
    return;
  }
  const result = await picker.select(playbackItems(playback), "Playback> ", {
    header: `${playback.paused ? "Paused" : "Now playing"}: ${playback.stationName}`,
  });
  if (result === null || result.item === null || result.item.key === "back") {
    return;
  }
  await applyPlaybackAction(service, result.item.key, stdout);
}

async function runAccelerator(service: RadioService, pressed: string, stdout: Output, stderr: Output): Promise<void> {
  const playback = await service.status();
  if (playback.state === "stopped") {
    stderr.write("Nothing is playing.\n");
    return;
  }
  if (pressed === PAUSE_KEY) {
    await applyPlaybackAction(service, playback.paused ? "resume" : "pause", stdout);
  } else if (pressed === RESTART_KEY) {
    await applyPlaybackAction(service, "restart", stdout);
  } else if (pressed === STOP_KEY) {
    await applyPlaybackAction(service, "stop", stdout);
  }
}

export function mainMenuItems(stations: readonly Station[], playback: PlaybackStatus): PickerItem[] {
  const items: PickerItem[] = [];
  if (playback.state !== "stopped") {
    items.push(pickerItem("action", "playback", `Playback controls: ${playback.stationName}`));
  }
  items.push(...stations.map((station) => pickerItem("station", station.youtubeId, station.name)));
  items.push(pickerItem("action", "add", "Add a station"));
  if (stations.length > 0) {
    items.push(pickerItem("action", "rename", "Rename a station"));
    items.push(pickerItem("action", "delete", "Delete a station"));
  }
  items.push(pickerItem("action", "quit", "Quit"));
  return items;
}

/**
 * The menu header. `accelerators` says whether fzf was started with the playback keys
 * armed, which is what decides if the hint for them is true. It defaults to "something
 * is playing", which is how the menu arms them.
 */
export function mainMenuHeader(playback: PlaybackStatus, options: { accelerators?: boolean } = {}): string {
  const lines: string[] = [];
  if (playback.state !== "stopped") {
    lines.push(`${playback.paused ? "Paused" : "Now playing"}: ${playback.stationName}`);
  }
  lines.push(NAVIGATION_HINT);
  if (options.accelerators ?? playback.state !== "stopped") {
    lines.push(ACCELERATOR_HINT);
  }
  return lines.join("\n");
}

/** Performs one menu selection. Returns false only when the session should end. */
async function dispatch(
  service: RadioService,
  picker: Picker,
  result: PickerResult,
  stations: readonly Station[],
  io: SessionIo,
): Promise<boolean> {
  if (PLAYBACK_KEYS.includes(result.key)) {
    await runAccelerator(service, result.key, io.stdout, io.stderr);
    return true;
  }
  const item = result.item;
  if (item === null) {
    return true;
  }
  if (item.kind === "station") {
    const station = stations.find((entry) => entry.youtubeId === item.key);
    if (station === undefined) {
      return true;
    }
    const played = await service.play(station.name, { exact: true });
    io.stdout.write(`Playing: ${played.station.name}\n`);
    return true;
  }
  if (item.key === "quit") {
    return false;
  }
  if (item.key === "playback") {
    await runPlayback(service, picker, io.stdout, io.stderr);
    return true;
  }
  if (item.key === "add") {
    await runAdd(service, picker, io);
    return true;
  }
  if (item.key === "rename") {
    await runRename(service, stations, picker, io);
    return true;
  }
  if (item.key === "delete") {
    await runDelete(service, stations, picker, io);
    return true;
  }
  throw new UsageError("Unknown picker action");
}

/**
 * Run the interactive radio until the user quits. The process lives only while the menu
 * is open. Quitting leaves the detached player running exactly as it was.
 */
export async function runSession(service: RadioService, picker: Picker, io: SessionIo): Promise<number> {
  let greeted = false;
  for (;;) {
    const stations = service.listStations();
    const playback = await service.status();
    if (stations.length === 0 && !greeted) {
      io.stdout.write(
        "Welcome to traumajunkee-radio. Add your first station with one YouTube video or livestream URL.\n",
      );
    }
    greeted = true;
    const ordered = stationMenuOrder(stations, { nowPlayingId: playback.youtubeId });
    const result = await picker.select(mainMenuItems(ordered, playback), "Radio> ", {
      header: mainMenuHeader(playback),
      // Always armed: a right-click can start playback in a menu opened with nothing playing,
      // and fzf cannot change its --expect keys once it is running.
      expect: PLAYBACK_KEYS,
      preview: true,
    });
    if (result === null) {
      return 0;
    }
    try {
      if (!(await dispatch(service, picker, result, ordered, io))) {
        return 0;
      }
    } catch (error) {
      if (!(error instanceof TraumajunkeeRadioError)) {
        throw error;
      }
      // A failed action returns to the menu. Only a picker that cannot render at all ends
      // the session, and that propagates from picker.select above.
      io.stderr.write(`Error: ${error.message}\n`);
    }
  }
}
