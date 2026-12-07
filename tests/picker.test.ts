import { afterEach, describe, expect, test } from "bun:test";

import type { AddResult, PlayResult, RadioService } from "../src/app.js";
import { DependencyError, DuplicateStationError, NotFoundError, PlayerError } from "../src/errors.js";
import { StringInput, TextCollector } from "../src/io.js";
import { Station, stoppedStatus, type PlaybackStatus } from "../src/models.js";
import {
  ACCELERATOR_HINT,
  FzfPicker,
  NAVIGATION_HINT,
  PAUSE_KEY,
  PLAYBACK_KEYS,
  RESTART_KEY,
  STOP_KEY,
  mainMenuHeader,
  mainMenuItems,
  pickerItem,
  playbackItems,
  runSession,
  selectStation,
  type FzfRunner,
  type PickerItem,
} from "../src/picker.js";
import type { RunResult } from "../src/process.js";
import { ScriptedPicker, TempRoots, downloadedStation, playing } from "./helpers.js";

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
    // After stop the menu drops the accelerators, which the last menu shows.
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
    expect(picker.expected[3]).toEqual([]);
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

  test("accelerators are offered only while something plays", async () => {
    const service = new FakeService([station]);
    const picker = new ScriptedPicker([{ key: STOP_KEY }, "Quit"]);

    const { stderr } = await run(service, picker);

    expect(picker.expected[0]).toEqual([]);
    expect(stderr).toContain("Nothing is playing");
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
