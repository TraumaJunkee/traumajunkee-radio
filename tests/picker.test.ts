import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";

import type { AddResult, PlayResult, RadioService } from "../src/app.js";
import { DependencyError, DuplicateStationError, NotFoundError, PlayerError } from "../src/errors.js";
import { PANE_STILL_MARKER } from "../src/fzf-control.js";
import { StringInput, TextCollector } from "../src/io.js";
import { Station, stoppedStatus, type PlaybackStatus } from "../src/models.js";
import {
  ACCELERATOR_HINT,
  FzfPicker,
  NAVIGATION_HINT,
  PAUSE_KEY,
  PLAYBACK_KEYS,
  PREVIEW_MIN_COLUMNS,
  PREVIEW_PERCENT,
  PREVIEW_VISIBILITY_BINDING,
  PREVIEW_WINDOW,
  RESTART_KEY,
  STOP_KEY,
  mainMenuHeader,
  mainMenuItems,
  pickerItem,
  playbackItems,
  runSession,
  selectStation,
  shellQuote,
  type FzfRunner,
  type PickerItem,
  type PreviewSupport,
} from "../src/picker.js";
import type { RunResult } from "../src/process.js";
import { ScriptedPicker, TempRoots, downloadedStation, playing, sleep, waitUntil } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

class RecordingRunner {
  calls: Array<{ command: readonly string[]; input: string }> = [];

  constructor(
    private readonly stdout: string,
    private readonly status = 0,
  ) {}

  run: FzfRunner = async (command, input): Promise<RunResult> => {
    this.calls.push({ command, input });
    return { status: this.status, signal: null, stdout: this.stdout, stderr: "" };
  };
}

class FakeService {
  calls: unknown[][] = [];
  playbackStatus: PlaybackStatus = stoppedStatus();
  addError: Error | null = null;
  playError: Error | null = null;
  restartError: Error | null = null;

  constructor(public stations: Station[]) {}

  listStations(): Station[] {
    this.calls.push(["list"]);
    return this.stations;
  }

  async status(): Promise<PlaybackStatus> {
    this.calls.push(["status"]);
    return this.playbackStatus;
  }

  async play(query: string, options: { exact?: boolean } = {}): Promise<PlayResult> {
    this.calls.push(["play", query, options.exact ?? false]);
    if (this.playError) {
      throw this.playError;
    }
    const station = this.stations.find((item) => item.name.toLowerCase() === query.toLowerCase()) ?? (this.stations[0] as Station);
    return { station, status: this.playbackStatus, downloadedNow: false };
  }

  async add(url: string, name: string): Promise<AddResult> {
    this.calls.push(["add", url, name]);
    if (this.addError) {
      throw this.addError;
    }
    return { station: this.stations[0] as Station, created: true };
  }

  async rename(query: string, name: string, options: { exact?: boolean } = {}): Promise<Station> {
    this.calls.push(["rename", query, name, options.exact ?? false]);
    return (this.stations[0] as Station).withName(name, "2026-08-18T20:00:00Z");
  }

  async delete(query: string, options: { exact?: boolean } = {}): Promise<Station> {
    this.calls.push(["delete", query, options.exact ?? false]);
    return this.stations[0] as Station;
  }

  async pause(): Promise<PlaybackStatus> {
    this.calls.push(["pause"]);
    this.playbackStatus = { ...this.playbackStatus, state: "paused", paused: true };
    return this.playbackStatus;
  }

  async resume(): Promise<PlaybackStatus> {
    this.calls.push(["resume"]);
    this.playbackStatus = { ...this.playbackStatus, state: "playing", paused: false };
    return this.playbackStatus;
  }

  async restart(): Promise<PlaybackStatus> {
    this.calls.push(["restart"]);
    if (this.restartError) {
      throw this.restartError;
    }
    return this.playbackStatus;
  }

  async stop(): Promise<PlaybackStatus> {
    this.calls.push(["stop"]);
    this.playbackStatus = stoppedStatus();
    return this.playbackStatus;
  }
}

describe("FzfPickerTests", () => {
  const item: PickerItem = pickerItem("station", "abcdefghijk", "Morrowind Lo-Fi");
  const row = "station\tabcdefghijk\tMorrowind Lo-Fi\n";

  test("picker uses fzf without a shell and returns opaque item", async () => {
    const runner = new RecordingRunner(row);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    const selected = await picker.select([item], "Station> ");

    const call = runner.calls[0] as (typeof runner.calls)[number];
    expect(call.command[0]).toBe("fzf");
    expect(call.command).toContain("--no-multi");
    expect(call.input).toBe(row);
    expect(selected).toEqual({ item, key: "" });
  });

  test("picker escape returns null", async () => {
    const picker = new FzfPicker({ executable: "fzf", runner: new RecordingRunner("", 130).run });
    expect(await picker.select([pickerItem("action", "quit", "Quit")], "Radio> ")).toBeNull();
  });

  test("header reaches fzf only when supplied", async () => {
    const runner = new RecordingRunner(row);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    await picker.select([item], "Radio> ", { header: "Now playing: X\nhint" });
    await picker.select([item], "Radio> ");

    expect(runner.calls[0]?.command).toContain("--header=Now playing: X\nhint");
    expect(runner.calls[0]?.command).toContain("--header-first");
    expect((runner.calls[1]?.command ?? []).filter((part) => part.startsWith("--header"))).toEqual([]);
  });

  test("ISC-24: the accelerator keys are ctrl-o, ctrl-r and ctrl-s, as in 0.2.0", () => {
    expect(PAUSE_KEY).toBe("ctrl-o");
    expect(RESTART_KEY).toBe("ctrl-r");
    expect(STOP_KEY).toBe("ctrl-s");
    expect([...PLAYBACK_KEYS]).toEqual(["ctrl-o", "ctrl-r", "ctrl-s"]);
    expect(NAVIGATION_HINT).toBe("arrows move  ·  type to search  ·  enter selects  ·  esc quits");
    expect(ACCELERATOR_HINT).toBe("ctrl-o pause or resume  ·  ctrl-r start over  ·  ctrl-s stop");
  });

  test("ISC-24: the fzf command line asks for exactly those keys and the 0.2.0 layout flags", async () => {
    const runner = new RecordingRunner(`\n${row}`);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    const selected = await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS });

    expect(runner.calls[0]?.command).toContain(`--expect=${PAUSE_KEY},${RESTART_KEY},${STOP_KEY}`);
    expect(runner.calls[0]?.command).toEqual([
      "fzf",
      "--height=80%",
      "--layout=reverse",
      "--border",
      "--no-multi",
      "--delimiter=\\t",
      "--with-nth=3..",
      "--prompt=Radio> ",
      "--expect=ctrl-o,ctrl-r,ctrl-s",
    ]);
    expect(selected).toEqual({ item, key: "" });
  });

  test("ISC-24: the session asks fzf for the accelerators only while something plays, and binds each to its action", async () => {
    const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk");
    const service = new FakeService([station]);
    service.playbackStatus = playing(station);
    const picker = new ScriptedPicker([{ key: PAUSE_KEY }, { key: RESTART_KEY }, { key: STOP_KEY }, "Quit"]);
    const stdout = new TextCollector();
    // The main menu always arms the keys, so a right-click can start playback in it.
    const code = await runSession(service as unknown as RadioService, picker, {
      stdin: new StringInput(""),
      stdout,
      stderr: new TextCollector(),
    });

    expect(code).toBe(0);
    expect(service.calls.filter((call) => ["pause", "resume", "restart", "stop"].includes(call[0] as string)).map((call) => call[0])).toEqual([
      "pause",
      "restart",
      "stop",
    ]);
    expect(picker.expected[0]).toEqual(["ctrl-o", "ctrl-r", "ctrl-s"]);
    expect(picker.expected[3]).toEqual([...PLAYBACK_KEYS]);
  });

  test("accelerator press reports the key alongside the row", async () => {
    const runner = new RecordingRunner(`${PAUSE_KEY}\n${row}`);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    expect(await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS })).toEqual({ item, key: PAUSE_KEY });
  });

  test("accelerator press with no matching row still reports the key", async () => {
    const runner = new RecordingRunner(`${STOP_KEY}\n`);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    expect(await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS })).toEqual({ item: null, key: STOP_KEY });
  });

  test("accelerator survives the no match exit code", async () => {
    // fzf exits 1 when the query matches nothing but still names the pressed key.
    // Reading that as a cancel would quit the session instead of acting.
    const runner = new RecordingRunner(`${STOP_KEY}\n`, 1);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    expect(await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS })).toEqual({ item: null, key: STOP_KEY });
  });

  test("no match without an accelerator is still a cancel", async () => {
    const picker = new FzfPicker({ executable: "fzf", runner: new RecordingRunner("\n", 1).run });
    expect(await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS })).toBeNull();
  });

  test("escape is a cancel even with accelerators armed", async () => {
    const picker = new FzfPicker({ executable: "fzf", runner: new RecordingRunner("", 130).run });
    expect(await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS })).toBeNull();
  });

  test("an unexpected first line is not mistaken for a key", async () => {
    const runner = new RecordingRunner(`not-a-key\n${row}`);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });

    expect(await picker.select([item], "Radio> ", { expect: PLAYBACK_KEYS })).toEqual({ item, key: "" });
  });

  test("empty selection without expect is a failure", async () => {
    const picker = new FzfPicker({ executable: "fzf", runner: new RecordingRunner("").run });
    await expect(picker.select([item], "Radio> ")).rejects.toBeInstanceOf(DependencyError);
  });

  test("an fzf failure carries its own diagnostic", async () => {
    const runner: FzfRunner = async () => ({ status: 2, signal: null, stdout: "", stderr: "bad option\n" });
    const picker = new FzfPicker({ executable: "fzf", runner });
    await expect(picker.select([item], "Radio> ")).rejects.toThrow(/Station picker failed: bad option/);
  });

  test("a row that names no known item is rejected", async () => {
    const picker = new FzfPicker({ executable: "fzf", runner: new RecordingRunner("station\tzzzzzzzzzzz\tGhost\n").run });
    await expect(picker.select([item], "Radio> ")).rejects.toThrow(/unknown station selection/);
  });

  test("a missing fzf names the homebrew formula", async () => {
    const saved = process.env["PATH"];
    process.env["PATH"] = "/nonexistent";
    try {
      await expect(new FzfPicker().select([item], "Radio> ")).rejects.toThrow(/brew install fzf/);
    } finally {
      process.env["PATH"] = saved;
    }
  });

  test("an empty menu never starts fzf", async () => {
    const runner = new RecordingRunner(row);
    const picker = new FzfPicker({ executable: "fzf", runner: runner.run });
    expect(await picker.select([], "Radio> ")).toBeNull();
    expect(runner.calls).toEqual([]);
  });
});

describe("MenuShapeTests", () => {
  const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk");
  const live = Station.live({
    youtubeId: "lmnopqrstuv",
    name: "Claude FM",
    canonicalUrl: "https://www.youtube.com/watch?v=lmnopqrstuv",
    liveStatus: "is_live",
    sourceTitle: "Live title",
    now: "2026-08-18T17:00:00Z",
  });
  const labels = (items: PickerItem[]): string[] => items.map((entry) => entry.label);

  test("playback controls replace the standalone stop item", () => {
    const names = labels(mainMenuItems([station], playing(station)));

    expect(names[0]).toBe("Playback controls: Morrowind Lo-Fi");
    expect(names).not.toContain("Stop playback");
    expect(names).toContain("Quit");
  });

  test("stopped menu has no playback controls", () => {
    const names = labels(mainMenuItems([station], stoppedStatus()));

    expect(names).not.toContain("Playback controls: Morrowind Lo-Fi");
    expect(names).toEqual(["Morrowind Lo-Fi", "Add a station", "Rename a station", "Delete a station", "Quit"]);
  });

  test("empty library offers only add and quit", () => {
    expect(labels(mainMenuItems([], stoppedStatus()))).toEqual(["Add a station", "Quit"]);
  });

  test("playing downloaded station can pause and start over", () => {
    expect(labels(playbackItems(playing(station)))).toEqual(["Pause", "Start over", "Stop", "Back"]);
  });

  test("paused downloaded station offers resume", () => {
    expect(labels(playbackItems(playing(station, true)))).toEqual(["Resume", "Start over", "Stop", "Back"]);
  });

  test("live station is never offered start over", () => {
    expect(labels(playbackItems(playing(live)))).toEqual(["Pause", "Stop", "Back"]);
    expect(labels(playbackItems(playing(live, true)))).toEqual(["Resume", "Stop", "Back"]);
  });

  test("header advertises search always and accelerators when playing", () => {
    const stopped = mainMenuHeader(stoppedStatus());
    const active = mainMenuHeader(playing(station));

    expect(stopped).toBe(NAVIGATION_HINT);
    expect(active).toContain("Now playing: Morrowind Lo-Fi");
    expect(active).toContain(NAVIGATION_HINT);
    expect(active).toContain(ACCELERATOR_HINT);
    expect(mainMenuHeader(playing(station, true))).toContain("Paused: Morrowind Lo-Fi");
  });
});

describe("SessionTests", () => {
  const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk");
  const other = Station.live({
    youtubeId: "lmnopqrstuv",
    name: "Claude FM",
    canonicalUrl: "https://www.youtube.com/watch?v=lmnopqrstuv",
    liveStatus: "is_live",
    sourceTitle: "Live title",
    now: "2026-08-18T17:00:00Z",
  });

  const run = async (service: FakeService, picker: ScriptedPicker, stdin = ""): Promise<{ code: number; stdout: string; stderr: string }> => {
    const stdout = new TextCollector();
    const stderr = new TextCollector();
    const code = await runSession(service as unknown as RadioService, picker, { stdin: new StringInput(stdin), stdout, stderr });
    return { code, stdout: stdout.text, stderr: stderr.text };
  };

  test("session returns to the menu after each action until quit", async () => {
    const service = new FakeService([station]);
    const picker = new ScriptedPicker(["Morrowind Lo-Fi", "Morrowind Lo-Fi", "Quit"]);

    const { code, stdout } = await run(service, picker);

    expect(code).toBe(0);
    expect(picker.menus).toHaveLength(3);
    expect(stdout.split("Playing: Morrowind Lo-Fi").length - 1).toBe(2);
  });

  test("escape ends the session", async () => {
    const { code } = await run(new FakeService([station]), new ScriptedPicker([null]));
    expect(code).toBe(0);
  });

  test("selecting a station plays it by exact name", async () => {
    const service = new FakeService([station]);

    const { code, stdout } = await run(service, new ScriptedPicker(["Morrowind Lo-Fi", "Quit"]));

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["play", "Morrowind Lo-Fi", true]);
    expect(stdout).toContain("Playing: Morrowind Lo-Fi");
  });

  test("first run explains library once and offers add", async () => {
    const service = new FakeService([]);
    service.addError = new NotFoundError("no station");
    const picker = new ScriptedPicker(["Add a station", "Quit"]);

    const { code, stdout } = await run(service, picker, "https://youtu.be/abcdefghijk\nA name\n");

    expect(code).toBe(0);
    expect(stdout.split("Add your first station").length - 1).toBe(1);
    expect(picker.labels(0)).toContain("Add a station");
  });

  test("rename and delete actions use a station picker", async () => {
    const renameService = new FakeService([station]);
    const renamed = await run(renameService, new ScriptedPicker(["Rename a station", "Morrowind Lo-Fi", "Quit"]), "TES Radio\n");
    const deleteService = new FakeService([station]);
    const deleted = await run(deleteService, new ScriptedPicker(["Delete a station", "Morrowind Lo-Fi", "Quit"]), "yes\n");

    expect(renamed.code).toBe(0);
    expect(deleted.code).toBe(0);
    expect(renameService.calls).toContainEqual(["rename", "Morrowind Lo-Fi", "TES Radio", true]);
    expect(deleteService.calls).toContainEqual(["delete", "Morrowind Lo-Fi", true]);
  });

  test("duplicate add can play existing station without downloading", async () => {
    const service = new FakeService([station]);
    service.addError = new DuplicateStationError(station);
    const picker = new ScriptedPicker(["Add a station", "Play existing station", "Quit"]);

    const { code } = await run(service, picker, "https://youtu.be/abcdefghijk\nAnother name\n");

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["play", station.name, true]);
  });

  test("failed action reports and returns to the menu", async () => {
    const service = new FakeService([station]);
    service.playError = new NotFoundError("No saved station matches: gone");
    const picker = new ScriptedPicker(["Morrowind Lo-Fi", "Quit"]);

    const { code, stdout, stderr } = await run(service, picker);

    expect(code).toBe(0);
    expect(stderr).toContain("No saved station matches");
    expect(stdout).not.toContain("Playing:");
    expect(picker.menus).toHaveLength(2);
  });

  test("playback submenu pauses the active station", async () => {
    const service = new FakeService([station]);
    service.playbackStatus = playing(station);
    const picker = new ScriptedPicker(["Playback controls: Morrowind Lo-Fi", "Pause", "Quit"]);

    const { code, stdout } = await run(service, picker);

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["pause"]);
    expect(stdout).toContain("Paused: Morrowind Lo-Fi");
    expect(picker.prompts[1]).toBe("Playback> ");
  });

  test("playback submenu back changes nothing", async () => {
    const service = new FakeService([station]);
    service.playbackStatus = playing(station);
    const picker = new ScriptedPicker(["Playback controls: Morrowind Lo-Fi", "Back", "Quit"]);

    const { code } = await run(service, picker);

    expect(code).toBe(0);
    expect(service.calls).not.toContainEqual(["pause"]);
    expect(service.calls).not.toContainEqual(["stop"]);
  });

  test("accelerator toggles pause then resume", async () => {
    const service = new FakeService([station]);
    service.playbackStatus = playing(station);
    const picker = new ScriptedPicker([{ key: PAUSE_KEY }, { key: PAUSE_KEY }, "Quit"]);

    const { code, stdout } = await run(service, picker);

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["pause"]);
    expect(service.calls).toContainEqual(["resume"]);
    expect(stdout).toContain("Paused: Morrowind Lo-Fi");
    expect(stdout).toContain("Resumed: Morrowind Lo-Fi");
  });

  test("the keys are armed even when nothing plays, so a right-click that starts playback can use them", async () => {
    const service = new FakeService([station]);
    const picker = new ScriptedPicker([{ key: STOP_KEY }, "Quit"]);

    const { stderr } = await run(service, picker);

    expect(picker.expected[0]).toEqual([...PLAYBACK_KEYS]);
    // Pressing one with nothing playing says so and returns to the menu.
    expect(stderr).toContain("Nothing is playing");
    expect(picker.expected.length).toBe(2);
  });

  test("the header advertises the keys only while something plays", () => {
    expect(mainMenuHeader(stoppedStatus())).not.toContain("ctrl-o");
    expect(mainMenuHeader(playing(station))).toContain("ctrl-o");
  });

  test("stop accelerator stops and the menu drops playback controls", async () => {
    const service = new FakeService([station]);
    service.playbackStatus = playing(station);
    const picker = new ScriptedPicker([{ key: STOP_KEY }, "Quit"]);

    const { code, stdout } = await run(service, picker);

    expect(code).toBe(0);
    expect(picker.expected[0]).toEqual([...PLAYBACK_KEYS]);
    expect(service.calls).toContainEqual(["stop"]);
    expect(stdout).toContain("Stopped");
    expect(picker.labels(1)).not.toContain("Playback controls: Morrowind Lo-Fi");
  });

  test("start over accelerator on a live station reports and continues", async () => {
    const service = new FakeService([other]);
    service.playbackStatus = playing(other);
    service.restartError = new PlayerError("A live station cannot start over");
    const picker = new ScriptedPicker([{ key: RESTART_KEY }, "Quit"]);

    const { code, stderr } = await run(service, picker);

    expect(code).toBe(0);
    expect(stderr).toContain("cannot start over");
    expect(picker.menus).toHaveLength(2);
  });

  test("menu puts the playing station first then recent plays", async () => {
    const recent = station.withLastPlayed("2026-08-20T10:00:00Z");
    const older = other.withLastPlayed("2026-08-19T10:00:00Z");
    const never = downloadedStation("Aardvark Radio", "zyxwvutsrqp");
    const service = new FakeService([recent, older, never]);
    service.playbackStatus = playing(older);
    const picker = new ScriptedPicker(["Quit"]);

    await run(service, picker);

    expect(picker.labels(0).slice(0, 4)).toEqual([
      "Playback controls: Claude FM",
      "Claude FM",
      "Morrowind Lo-Fi",
      "Aardvark Radio",
    ]);
  });

  test("select station preserves station identity", async () => {
    const selected = await selectStation([station, other], new ScriptedPicker(["Claude FM"]), { prompt: "Match> " });
    expect(selected).toEqual(other);
  });

  test("select station cancel returns null", async () => {
    expect(await selectStation([station], new ScriptedPicker([null]))).toBeNull();
  });

  test("a picker that cannot render ends the session with its error, not a loop", async () => {
    const service = new FakeService([station]);
    const picker = {
      select: async (): Promise<never> => {
        throw new DependencyError("fzf is not installed; run: brew install fzf");
      },
    };

    await expect(runSession(service as unknown as RadioService, picker, { stdin: new StringInput(""), stdout: new TextCollector(), stderr: new TextCollector() })).rejects.toBeInstanceOf(
      DependencyError,
    );
  });
});

const item = pickerItem("station", "abcdefghijk", "Morrowind Lo-Fi");
const ROW = "station\tabcdefghijk\tMorrowind Lo-Fi\n";
const OK: RunResult = { status: 0, signal: null, stdout: ROW, stderr: "" };

const SELF = ["/usr/local/bin/node", "/opt/traumajunkee-radio/dist/cli.js"] as const;

function supportIn(root: string, extra: Partial<PreviewSupport> = {}): PreviewSupport {
  return { selfCommand: SELF, cacheDir: path.join(root, "cache"), tickMs: 10, post: async () => true, ...extra };
}

/** Runs a fake fzf for `holdMs`, recording the command line. */
class FakeFzf {
  commands: string[][] = [];
  socketDirectories: string[] = [];
  /** Mode of the socket's directory at the moment fzf "started". */
  directoryModes: number[] = [];

  constructor(
    private readonly holdMs = 0,
    private readonly result: RunResult = OK,
  ) {}

  run: FzfRunner = async (command) => {
    this.commands.push([...command]);
    const listen = command.find((part) => part.startsWith("--listen="));
    if (listen !== undefined) {
      const directory = path.dirname(listen.slice("--listen=".length));
      this.socketDirectories.push(directory);
      this.directoryModes.push(statSync(directory).mode & 0o777);
    }
    if (this.holdMs > 0) {
      await sleep(this.holdMs);
    }
    return this.result;
  };

  get command(): string[] {
    return this.commands[0] as string[];
  }
}

describe("ISC-27, ISC-28: the pane's size, wrapping and the 80 column limit", () => {
  test("the preview command, window and visibility binding reach fzf", async () => {
    const root = roots.make();
    const fzf = new FakeFzf();
    const picker = new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(root) });

    await picker.select([item], "Radio> ", { preview: true });

    expect(fzf.command).toContain(
      "--preview='/usr/local/bin/node' '/opt/traumajunkee-radio/dist/cli.js' __preview {2}",
    );
    expect(fzf.command).toContain(`--preview-window=${PREVIEW_WINDOW}`);
    expect(fzf.command).toContain(`--bind=${PREVIEW_VISIBILITY_BINDING}`);
  });

  test("ISC-28: the window wraps long lines", () => {
    expect(PREVIEW_WINDOW.split(",")).toContain("wrap");
    expect(PREVIEW_WINDOW).toBe("right,35%,wrap,border-left");
    expect(PREVIEW_PERCENT).toBe(35);
  });

  test("ISC-27: the pane is hidden when fzf is narrower than 80 terminal columns", () => {
    // fzf reports the terminal width minus the 4 columns its --border takes, so 80 is 76.
    expect(PREVIEW_MIN_COLUMNS).toBe(80);
    expect(PREVIEW_VISIBILITY_BINDING).toBe(
      'start,resize:transform:[ "$FZF_COLUMNS" -lt 76 ] && echo hide-preview || echo show-preview',
    );
  });

  test("the visibility binding really decides by that rule (run through sh)", () => {
    const rule = PREVIEW_VISIBILITY_BINDING.slice("start,resize:transform:".length);
    const decide = (columns: number): string =>
      spawnSync("sh", ["-c", rule], { env: { FZF_COLUMNS: String(columns), PATH: process.env["PATH"] ?? "" }, encoding: "utf8" }).stdout.trim();

    // A terminal of N columns gives fzf N - 4.
    expect(decide(79 - 4)).toBe("hide-preview");
    expect(decide(80 - 4)).toBe("show-preview");
    expect(decide(200 - 4)).toBe("show-preview");
    expect(decide(40 - 4)).toBe("hide-preview");
  });
});

describe("ISC-33: fzf listens on a unix socket inside a private directory of the cache", () => {
  test("the --listen value is a .sock path under the cache directory, never a port", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const fzf = new FakeFzf();
    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true });

    const listens = fzf.command.filter((part) => part.startsWith("--listen"));
    expect(listens.length).toBe(1);
    const value = (listens[0] as string).slice("--listen=".length);
    expect(listens[0]).toStartWith("--listen=");
    expect(path.isAbsolute(value)).toBe(true);
    expect(value.startsWith(`${support.cacheDir}${path.sep}`)).toBe(true);
    expect(value.endsWith(".sock")).toBe(true);
    expect(value).not.toMatch(/^\d+$/);
    expect(value).not.toMatch(/:\d+$/);
    expect(fzf.command.some((part) => part.startsWith("--listen-unsafe"))).toBe(false);
    expect(fzf.command).not.toContain("--listen");
  });

  test("that directory is mode 0700 even when the cache directory is not", async () => {
    const root = roots.make();
    const support = supportIn(root);
    mkdirSync(support.cacheDir, { recursive: true });
    chmodSync(support.cacheDir, 0o755);
    const fzf = new FakeFzf();

    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true });

    expect(fzf.directoryModes).toEqual([0o700]);
  });

  test("the cache directory is created 0700 when it does not exist yet", async () => {
    const root = roots.make();
    const support = supportIn(root);
    await new FzfPicker({ executable: "fzf", runner: new FakeFzf().run, preview: support }).select([item], "Radio> ", { preview: true });

    expect(statSync(support.cacheDir).mode & 0o777).toBe(0o700);
  });

  test("a cache path too long for a unix socket drops the control socket but keeps the pane", async () => {
    const root = roots.make();
    const support = supportIn(root, { cacheDir: path.join(root, "x".repeat(120)) });
    const fzf = new FakeFzf();

    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true });

    expect(fzf.command.some((part) => part.startsWith("--listen"))).toBe(false);
    expect(fzf.command.some((part) => part.startsWith("--preview="))).toBe(true);
    expect(readdirSync(support.cacheDir)).toEqual([]);
  });
});

describe("right-click binding", () => {
  test("it runs the hidden __click command in the background with the row's kind and key", async () => {
    const root = roots.make();
    const fzf = new FakeFzf();
    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(root) }).select([item], "Radio> ", { preview: true });

    expect(fzf.command).toContain(
      "--bind=right-click:execute-silent:'/usr/local/bin/node' '/opt/traumajunkee-radio/dist/cli.js' __click {1} {2} >/dev/null 2>&1 </dev/null &",
    );
  });

  test("it says whether the accelerator keys are armed, so the header it redraws stays true", async () => {
    const root = roots.make();
    const fzf = new FakeFzf(0, { ...OK, stdout: `\n${ROW}` });
    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(root) }).select([item], "Radio> ", {
      preview: true,
      expect: ["ctrl-o"],
    });

    expect(fzf.command.find((part) => part.startsWith("--bind=right-click:"))).toContain("__click --accelerators {1} {2}");
  });
});

describe("a menu without the pane", () => {
  test("no preview flags unless the caller asks for them", async () => {
    const fzf = new FakeFzf();
    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(roots.make()) }).select([item], "Rename> ");

    expect(fzf.command.filter((part) => /preview|listen|right-click/.test(part))).toEqual([]);
  });

  test("no preview flags when the picker was built without support for them", async () => {
    const fzf = new FakeFzf();
    await new FzfPicker({ executable: "fzf", runner: fzf.run }).select([item], "Radio> ", { preview: true });

    expect(fzf.command.filter((part) => /preview|listen|right-click/.test(part))).toEqual([]);
  });

  test("the main menu asks for the pane, the other menus do not", async () => {
    const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk");
    const service = {
      listStations: () => [station],
      status: async () => stoppedStatus(),
    };
    const picker = new ScriptedPicker(["Quit"]);
    await runSession(service as unknown as RadioService, picker, {
      stdin: new StringInput(""),
      stdout: new TextCollector(),
      stderr: new TextCollector(),
    });

    expect(picker.previews).toEqual([true]);
  });
});

describe("shell quoting of the preview command", () => {
  test("a word survives the trip through sh -c unchanged", () => {
    const words = [
      "/plain/path/cli.js",
      "/with space/and 'quote'/cli.js",
      '/dollar $HOME and `tick` and "double"/cli.js',
      "/semi;colon && pipe | redirect > file/cli.js",
      "/paren (a) {b} [c]/cli.js",
      "/unicode ラジオ 東京/cli.js",
      "",
    ];
    for (const word of words) {
      const result = spawnSync("sh", ["-c", `printf %s ${shellQuote(word)}`], { encoding: "utf8" });
      expect(result.stdout).toBe(word);
    }
  });

  test("a node and script path with spaces and quotes arrive as two whole arguments", async () => {
    const root = roots.make();
    const fzf = new FakeFzf();
    const support = supportIn(root, { selfCommand: ["/Applications/My Node/node", "/home/o'neil/radio dir/cli.js"] });
    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true });

    const flag = fzf.command.find((part) => part.startsWith("--preview=")) as string;
    const shellWords = spawnSync("sh", ["-c", `printf '%s\\n' ${flag.slice("--preview=".length).replace("{2}", "KEY")}`], {
      encoding: "utf8",
    });
    expect(shellWords.stdout.split("\n").slice(0, 4)).toEqual([
      "/Applications/My Node/node",
      "/home/o'neil/radio dir/cli.js",
      "__preview",
      "KEY",
    ]);
  });
});

describe("the ticker that moves the marquee", () => {
  class SpyPost {
    calls: Array<{ socketPath: string; action: string }> = [];
    post = async (socketPath: string, action: string): Promise<boolean> => {
      this.calls.push({ socketPath, action });
      return true;
    };
  }

  test("while fzf runs it asks for a redraw many times a second", async () => {
    const root = roots.make();
    const spy = new SpyPost();
    const fzf = new FakeFzf(150);

    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(root, { post: spy.post }) }).select([item], "Radio> ", {
      preview: true,
    });

    expect(spy.calls.length).toBeGreaterThanOrEqual(4);
    expect(new Set(spy.calls.map((call) => call.action))).toEqual(new Set(["refresh-preview"]));
    expect(new Set(spy.calls.map((call) => call.socketPath))).toEqual(new Set([`${fzf.socketDirectories[0]}${path.sep}fzf.sock`]));
  });

  test("it asks four times a second by default", async () => {
    const root = roots.make();
    const spy = new SpyPost();
    const support = supportIn(root, { post: spy.post });
    delete (support as { tickMs?: number }).tickMs;

    await new FzfPicker({ executable: "fzf", runner: new FakeFzf(1100).run, preview: support }).select([item], "Radio> ", { preview: true });

    expect(spy.calls.length).toBeGreaterThanOrEqual(3);
    expect(spy.calls.length).toBeLessThanOrEqual(5);
  });

  const leavesNothingBehind = async (run: (picker: FzfPicker, spy: SpyPost) => Promise<unknown>): Promise<void> => {
    const root = roots.make();
    const support = supportIn(root);
    const spy = new SpyPost();
    support.post = spy.post;
    const exitListeners = process.listenerCount("exit");
    const termListeners = process.listenerCount("SIGTERM");
    const hupListeners = process.listenerCount("SIGHUP");
    const fzf = new FakeFzf(80);

    await run(new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }), spy);

    const callsWhenClosed = spy.calls.length;
    await sleep(120);
    // ISC-32: no timer still ticking, no socket directory left, no handler left on the process.
    expect(spy.calls.length).toBe(callsWhenClosed);
    expect(existsSync(fzf.socketDirectories[0] as string)).toBe(false);
    expect(readdirSync(support.cacheDir)).toEqual([]);
    expect(process.listenerCount("exit")).toBe(exitListeners);
    expect(process.listenerCount("SIGTERM")).toBe(termListeners);
    expect(process.listenerCount("SIGHUP")).toBe(hupListeners);
  };

  test("ISC-32: a normal choice stops the ticker and removes the socket", async () => {
    await leavesNothingBehind((picker) => picker.select([item], "Radio> ", { preview: true }));
  });

  test("ISC-32: Esc (status 130) stops the ticker and removes the socket", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const spy = new SpyPost();
    support.post = spy.post;
    const fzf = new FakeFzf(60, { status: 130, signal: null, stdout: "", stderr: "" });

    expect(await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true })).toBeNull();

    const calls = spy.calls.length;
    await sleep(80);
    expect(spy.calls.length).toBe(calls);
    expect(readdirSync(support.cacheDir)).toEqual([]);
  });

  test("ISC-32: no match (status 1) stops the ticker and removes the socket", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const spy = new SpyPost();
    support.post = spy.post;
    const fzf = new FakeFzf(40, { status: 1, signal: null, stdout: "", stderr: "" });

    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true });

    const calls = spy.calls.length;
    await sleep(60);
    expect(spy.calls.length).toBe(calls);
    expect(readdirSync(support.cacheDir)).toEqual([]);
  });

  test("ISC-32: an fzf that fails to start stops the ticker and removes the socket", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const spy = new SpyPost();
    support.post = spy.post;
    const runner: FzfRunner = async () => {
      await sleep(40);
      throw new Error("spawn fzf ENOENT");
    };

    await expect(new FzfPicker({ executable: "fzf", runner, preview: support }).select([item], "Radio> ", { preview: true })).rejects.toBeInstanceOf(
      DependencyError,
    );

    const calls = spy.calls.length;
    await sleep(60);
    expect(spy.calls.length).toBe(calls);
    expect(readdirSync(support.cacheDir)).toEqual([]);
  });

  test("ISC-32: a failing fzf (status 2) stops the ticker and removes the socket", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const spy = new SpyPost();
    support.post = spy.post;
    const fzf = new FakeFzf(40, { status: 2, signal: null, stdout: "", stderr: "bad option" });

    await expect(new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true })).rejects.toBeInstanceOf(
      DependencyError,
    );

    const calls = spy.calls.length;
    await sleep(60);
    expect(spy.calls.length).toBe(calls);
    expect(readdirSync(support.cacheDir)).toEqual([]);
  });

  test("ISC-32: leaving the menu for another action (the next menu opens a fresh socket) leaves one socket at a time", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const fzf = new FakeFzf(30);
    const picker = new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support });

    await picker.select([item], "Radio> ", { preview: true });
    expect(readdirSync(support.cacheDir)).toEqual([]);
    await picker.select([item], "Radio> ", { preview: true });
    expect(readdirSync(support.cacheDir)).toEqual([]);
    expect(fzf.socketDirectories[0]).not.toBe(fzf.socketDirectories[1]);
  });

  test("the process exit handler removes the socket directory when the process is ended mid-menu", async () => {
    const root = roots.make();
    const support = supportIn(root);
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (finish = resolve));
    const runner: FzfRunner = async () => {
      await held;
      return OK;
    };
    const exitListenersBefore = process.listeners("exit");
    const selecting = new FzfPicker({ executable: "fzf", runner, preview: support }).select([item], "Radio> ", { preview: true });
    await waitUntil(() => process.listenerCount("exit") > exitListenersBefore.length);
    expect(readdirSync(support.cacheDir).length).toBe(1);

    const added = process.listeners("exit").filter((listener) => !exitListenersBefore.includes(listener));
    expect(added.length).toBe(1);
    (added[0] as () => void)();

    expect(readdirSync(support.cacheDir)).toEqual([]);
    finish();
    await selecting;
  });

  test("the still marker pauses the redraws while the pane has nothing to animate", async () => {
    const root = roots.make();
    const support = supportIn(root);
    const spy = new SpyPost();
    support.post = spy.post;
    const runner: FzfRunner = async (command) => {
      const listen = command.find((part) => part.startsWith("--listen=")) as string;
      const marker = path.join(path.dirname(listen.slice("--listen=".length)), PANE_STILL_MARKER);
      writeFileSync(marker, "");
      await sleep(100);
      return OK;
    };

    await new FzfPicker({ executable: "fzf", runner, preview: support }).select([item], "Radio> ", { preview: true });

    expect(spy.calls).toEqual([]);
  });
});

describe("the header after a right-click keeps the hint for the keys that are armed", () => {
  const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk");

  test("armed keys keep their hint, unarmed keys do not advertise one", () => {
    expect(mainMenuHeader(playing(station), { accelerators: true })).toContain("ctrl-o pause or resume");
    expect(mainMenuHeader(playing(station), { accelerators: false })).not.toContain("ctrl-o");
    expect(mainMenuHeader(playing(station), { accelerators: false })).toContain("Now playing: Morrowind Lo-Fi");
    // Unchanged default: the keys are armed exactly when something plays.
    expect(mainMenuHeader(playing(station))).toContain("ctrl-o");
    expect(mainMenuHeader(stoppedStatus())).not.toContain("ctrl-o");
  });
});

describe("posting to a real unix socket server standing in for fzf", () => {
  test("the ticker's request reaches the socket as POST refresh-preview", async () => {
    const root = roots.make();
    const bodies: Array<{ method: string | undefined; body: string }> = [];
    let socketPath = "";
    const runner: FzfRunner = async (command) => {
      const listen = command.find((part) => part.startsWith("--listen=")) as string;
      socketPath = listen.slice("--listen=".length);
      const server = http.createServer((request, response) => {
        let body = "";
        request.setEncoding("utf8");
        request.on("data", (chunk: string) => (body += chunk));
        request.on("end", () => {
          bodies.push({ method: request.method, body });
          response.end();
        });
      });
      await new Promise<void>((resolve) => server.listen(socketPath, resolve));
      await waitUntil(() => bodies.length >= 2, 3000, "two refresh posts");
      await new Promise<void>((resolve) => server.close(() => resolve()));
      return OK;
    };
    const support: PreviewSupport = { selfCommand: SELF, cacheDir: path.join(root, "cache"), tickMs: 10 };

    await new FzfPicker({ executable: "fzf", runner, preview: support }).select([item], "Radio> ", { preview: true });

    expect(bodies.slice(0, 2)).toEqual([
      { method: "POST", body: "refresh-preview" },
      { method: "POST", body: "refresh-preview" },
    ]);
  });
});

describe("ISC-38..40: the rows can be reloaded under the cursor", () => {
  test("fzf tracks the focused row by its key, so a reload leaves the cursor where it was", async () => {
    const fzf = new FakeFzf();
    await new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(roots.make()) }).select([item], "Radio> ", { preview: true });

    expect(fzf.command).toContain("--track");
    // The key is the second tab-separated field of every row.
    expect(fzf.command).toContain("--id-nth=2");
    expect(fzf.command).toContain("--delimiter=\\t");
  });

  test("a menu without the pane does not track", async () => {
    const fzf = new FakeFzf();
    await new FzfPicker({ executable: "fzf", runner: fzf.run }).select([item], "Rename> ");

    expect(fzf.command).not.toContain("--track");
    expect(fzf.command.some((part) => part.startsWith("--id-nth"))).toBe(false);
  });

  test("a row that only exists after a reload can still be chosen", async () => {
    const fzf = new FakeFzf(0, { ...OK, stdout: "action\tplayback\tPlayback controls: Morrowind Lo-Fi\n" });
    const picker = new FzfPicker({ executable: "fzf", runner: fzf.run, preview: supportIn(roots.make()) });

    const result = await picker.select([item], "Radio> ", { preview: true });

    expect(result).toEqual({ item: pickerItem("action", "playback", "Playback controls: Morrowind Lo-Fi"), key: "" });
  });

  test("without a control socket nothing can reload, so an unknown row is still an error", async () => {
    const fzf = new FakeFzf(0, { ...OK, stdout: "action\tplayback\tPlayback controls: X\n" });
    const support = supportIn(roots.make(), { cacheDir: path.join(roots.make(), "x".repeat(120)) });

    await expect(new FzfPicker({ executable: "fzf", runner: fzf.run, preview: support }).select([item], "Radio> ", { preview: true })).rejects.toBeInstanceOf(
      DependencyError,
    );
  });

  test("a menu that never had a pane rejects a row it did not list", async () => {
    const fzf = new FakeFzf(0, { ...OK, stdout: "action\tplayback\tPlayback controls: X\n" });

    await expect(new FzfPicker({ executable: "fzf", runner: fzf.run }).select([item], "Radio> ")).rejects.toBeInstanceOf(DependencyError);
  });
});
