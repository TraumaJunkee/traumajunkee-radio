import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";

import type { AddResult, PlayResult, RadioService } from "../src/app.js";
import { normalizeArgv, parseArguments } from "../src/args.js";
import { AmbiguousMatchError, ExitCode, NotFoundError, PlayerError } from "../src/errors.js";
import { StringInput, TextCollector, type LineInput } from "../src/io.js";
import { main } from "../src/main.js";
import { Station, stoppedStatus, type PlaybackStatus } from "../src/models.js";
import type { AppPaths } from "../src/paths.js";
import type { Picker } from "../src/picker.js";
import { pythonJson } from "../src/python-json.js";
import { VERSION } from "../src/version.js";
import { ScriptedPicker, TempRoots } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

class FakeService {
  calls: unknown[][] = [];
  playError: Error | null = null;
  restartError: Error | null = null;
  playbackStatus: PlaybackStatus = stoppedStatus();

  constructor(public stations: Station[]) {}

  listStations(): Station[] {
    this.calls.push(["list"]);
    return this.stations;
  }

  async play(query: string, options: { exact?: boolean } = {}): Promise<PlayResult> {
    this.calls.push(["play", query, options.exact ?? false]);
    if (this.playError) {
      throw this.playError;
    }
    const station = this.stations.find((item) => item.name.toLowerCase() === query.toLowerCase()) ?? (this.stations[0] as Station);
    return {
      station,
      status: {
        state: "playing",
        youtubeId: station.youtubeId,
        stationName: station.name,
        kind: station.kind,
        paused: false,
        startedAt: "2026-08-18T18:00:00Z",
      },
      downloadedNow: false,
    };
  }

  async add(url: string, name: string): Promise<AddResult> {
    this.calls.push(["add", url, name]);
    return { station: this.stations[0] as Station, created: true };
  }

  async status(): Promise<PlaybackStatus> {
    this.calls.push(["status"]);
    return this.playbackStatus;
  }

  async pause(): Promise<PlaybackStatus> {
    this.calls.push(["pause"]);
    return this.playbackStatus;
  }

  async resume(): Promise<PlaybackStatus> {
    this.calls.push(["resume"]);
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
    return stoppedStatus();
  }

  search(query: string, options: { exact?: boolean } = {}): Station[] {
    this.calls.push(["search", query, options.exact ?? false]);
    return this.stations.filter((item) => item.name.toLowerCase().includes(query.toLowerCase()));
  }

  async rename(query: string, name: string, options: { exact?: boolean } = {}): Promise<Station> {
    this.calls.push(["rename", query, name, options.exact ?? false]);
    return (this.stations[0] as Station).withName(name, "2026-08-18T19:00:00Z");
  }

  async delete(query: string, options: { exact?: boolean } = {}): Promise<Station> {
    this.calls.push(["delete", query, options.exact ?? false]);
    return this.stations[0] as Station;
  }
}

describe("CliTests", () => {
  let root: string;
  let environment: Record<string, string>;
  let station: Station;
  let other: Station;
  let service: FakeService;

  beforeEach(() => {
    root = roots.make();
    environment = {
      TRAUMAJUNKEE_RADIO_DATA_DIR: path.join(root, "data"),
      TRAUMAJUNKEE_RADIO_CACHE_DIR: path.join(root, "cache"),
    };
    station = Station.downloaded({
      youtubeId: "abcdefghijk",
      name: "Morrowind Lo-Fi",
      canonicalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      audioFilename: "abcdefghijk.webm",
      sourceTitle: "Original title",
      now: "2026-08-18T17:00:00Z",
    });
    other = Station.live({
      youtubeId: "lmnopqrstuv",
      name: "Morrowind Ambience",
      canonicalUrl: "https://www.youtube.com/watch?v=lmnopqrstuv",
      liveStatus: "is_live",
      sourceTitle: "Live title",
      now: "2026-08-18T17:00:00Z",
    });
    service = new FakeService([station]);
  });

  const runCli = async (
    argv: string[],
    options: {
      service?: FakeService;
      serviceFactory?: (paths: AppPaths) => RadioService;
      stdin?: LineInput;
      pickerFactory?: () => Picker;
    } = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> => {
    const stdout = new TextCollector();
    const stderr = new TextCollector();
    const selected = options.service ?? service;
    const code = await main(argv, {
      environ: environment,
      stdin: options.stdin ?? new StringInput(""),
      stdout,
      stderr,
      serviceFactory: options.serviceFactory ?? (() => selected as unknown as RadioService),
      ...(options.pickerFactory ? { pickerFactory: options.pickerFactory } : {}),
    });
    return { code, stdout: stdout.text, stderr: stderr.text };
  };

  const interactive = (text = ""): LineInput => new StringInput(text, { isTTY: true });

  const forbidden = (message: string) => (): never => {
    throw new Error(message);
  };

  test("agent help is read only and documents automation contract", async () => {
    const { code, stdout, stderr } = await runCli(["--agent-help"], { serviceFactory: forbidden("help must not initialize the service") });

    expect(code).toBe(0);
    expect(stdout).toContain("traumajunkee-radio list --json");
    expect(stdout).toContain("--no-interactive");
    expect(stdout).toContain("Exit statuses");
    expect(stdout).toContain("Mutating commands");
    expect(stderr).toBe("");
    expect(existsSync(path.join(root, "data"))).toBe(false);
    expect(existsSync(path.join(root, "cache"))).toBe(false);
  });

  test("human help is read only and advertises agent help", async () => {
    const { code, stdout, stderr } = await runCli(["--help"], { serviceFactory: forbidden("help must not initialize the service") });

    expect(code).toBe(0);
    expect(stdout).toContain("--agent-help");
    expect(stdout).toContain("traumajunkee-radio QUERY");
    expect(stdout).toContain("tjradio");
    expect(stderr).toBe("");
    expect(existsSync(path.join(root, "data"))).toBe(false);
  });

  test("version is read only", async () => {
    const { code, stdout, stderr } = await runCli(["--version"], { serviceFactory: forbidden("service initialized") });

    expect(code).toBe(0);
    expect(stdout).toBe(`traumajunkee-radio ${VERSION}\n`);
    expect(stderr).toBe("");
  });

  test("list plain prints one station name per line", async () => {
    service.stations = [station, other];

    const { code, stdout, stderr } = await runCli(["list"]);

    expect(code).toBe(0);
    expect(stdout).toBe("Morrowind Lo-Fi\nMorrowind Ambience\n");
    expect(stderr).toBe("");
  });

  test("list json is one versioned document", async () => {
    const { code, stdout, stderr } = await runCli(["list", "--json"]);

    expect(code).toBe(0);
    const payload = JSON.parse(stdout);
    expect(payload.schema_version).toBe(2);
    expect(payload.stations).toEqual([station.toRecord()]);
    expect(stderr).toBe("");
  });

  test("shorthand query starts station without picker", async () => {
    const { code, stdout, stderr } = await runCli(["Morrowind"]);

    expect(code).toBe(0);
    expect(service.calls).toEqual([["play", "Morrowind", false]]);
    expect(stdout).toContain("Playing: Morrowind Lo-Fi");
    expect(stderr).toBe("");
  });

  test("global noninteractive flag can precede shorthand query", () => {
    expect(normalizeArgv(["--no-interactive", "Morrowind"])).toEqual(["--no-interactive", "play", "Morrowind"]);
  });

  test("ambiguous noninteractive query prints candidates", async () => {
    const ambiguous = new FakeService([station, other]);
    ambiguous.playError = new AmbiguousMatchError("morrowind", ambiguous.stations);

    const { code, stdout, stderr } = await runCli(["--no-interactive", "play", "morrowind"], { service: ambiguous });

    expect(code).toBe(ExitCode.AMBIGUOUS);
    expect(stdout).toBe("Morrowind Lo-Fi\nMorrowind Ambience\n");
    expect(stderr).toContain("matches more than one");
  });

  test("add requires values without interaction", async () => {
    const { code, stdout, stderr } = await runCli(["--no-interactive", "add"]);

    expect(code).toBe(ExitCode.USAGE);
    expect(stdout).toBe("");
    expect(stderr).toContain("URL and --name");
    expect(service.calls).toEqual([]);
  });

  test("add with values is noninteractive", async () => {
    const { code, stdout, stderr } = await runCli(["add", "https://youtu.be/abcdefghijk", "--name", "Morrowind Lo-Fi"]);

    expect(code).toBe(0);
    expect(service.calls).toEqual([["add", "https://youtu.be/abcdefghijk", "Morrowind Lo-Fi"]]);
    expect(stdout).toContain("Saved: Morrowind Lo-Fi");
    expect(stderr).toBe("");
  });

  test("delete requires yes without interaction", async () => {
    const { code, stdout, stderr } = await runCli(["delete", "Morrowind"]);

    expect(code).toBe(ExitCode.CONFIRMATION_REQUIRED);
    expect(stdout).toBe("");
    expect(stderr).toContain("--yes");
    expect(service.calls).toEqual([]);
  });

  test("delete yes and rename are scriptable", async () => {
    const deleted = await runCli(["delete", "Morrowind", "--yes"]);
    const renamed = await runCli(["rename", "Morrowind", "--name", "TES Radio"]);

    expect(deleted.code).toBe(0);
    expect(renamed.code).toBe(0);
    expect(service.calls).toContainEqual(["delete", "Morrowind", false]);
    expect(service.calls).toContainEqual(["rename", "Morrowind", "TES Radio", false]);
    expect(renamed.stdout).toContain("Renamed: TES Radio");
  });

  test("status json matches agent schema", async () => {
    service.playbackStatus = {
      state: "paused",
      youtubeId: station.youtubeId,
      stationName: station.name,
      kind: station.kind,
      paused: true,
      startedAt: "2026-08-18T18:00:00Z",
    };

    const { code, stdout, stderr } = await runCli(["status", "--json"]);

    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      state: "paused",
      station: { youtube_id: "abcdefghijk", name: "Morrowind Lo-Fi", kind: "downloaded" },
      paused: true,
      started_at: "2026-08-18T18:00:00Z",
    });
    expect(stderr).toBe("");
  });

  test("typed errors map to stable exit status", async () => {
    service.playError = new NotFoundError("No saved station matches: jazz");

    const { code, stdout, stderr } = await runCli(["play", "jazz"]);

    expect(code).toBe(ExitCode.NOT_FOUND);
    expect(stdout).toBe("");
    expect(stderr).toContain("No saved station");
  });

  test("an untyped failure is an internal error with exit status 1", async () => {
    service.playError = new TypeError("surprise");

    const { code, stdout, stderr } = await runCli(["play", "jazz"]);

    expect(code).toBe(ExitCode.INTERNAL);
    expect(stdout).toBe("");
    expect(stderr).toBe("Internal error: surprise\n");
  });

  test("no arguments in tty opens main picker", async () => {
    const picker = new ScriptedPicker(["Morrowind Lo-Fi", "Quit"]);

    const { code, stdout, stderr } = await runCli([], { stdin: interactive(), pickerFactory: () => picker });

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["play", "Morrowind Lo-Fi", true]);
    expect(stdout).toContain("Playing: Morrowind Lo-Fi");
    expect(stderr).toBe("");
  });

  test("no interactive never constructs picker", async () => {
    const { code, stdout, stderr } = await runCli(["--no-interactive"], {
      stdin: interactive(),
      pickerFactory: forbidden("picker initialized"),
    });

    expect(code).toBe(ExitCode.USAGE);
    expect(stdout).toBe("");
    expect(stderr).toContain("No command supplied");
  });

  test("interactive ambiguous play uses narrowed picker", async () => {
    const ambiguous = new FakeService([station, other]);
    ambiguous.playError = new AmbiguousMatchError("morrowind", ambiguous.stations);
    const originalPlay = ambiguous.play.bind(ambiguous);
    ambiguous.play = async (query, options = {}) => {
      if (options.exact) {
        ambiguous.playError = null;
      }
      return originalPlay(query, options);
    };
    const picker = new ScriptedPicker(["Morrowind Ambience"]);

    const { code, stdout, stderr } = await runCli(["play", "morrowind"], {
      service: ambiguous,
      stdin: interactive(),
      pickerFactory: () => picker,
    });

    expect(code).toBe(0);
    expect(ambiguous.calls).toContainEqual(["play", "Morrowind Ambience", true]);
    expect(stdout).toContain("Playing: Morrowind Ambience");
    expect(stderr).toBe("");
  });

  test("interactive add prompts for missing values", async () => {
    const { code, stdout, stderr } = await runCli(["add"], {
      stdin: interactive("https://youtu.be/abcdefghijk\nMorrowind Lo-Fi\n"),
      pickerFactory: () => new ScriptedPicker([]),
    });

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["add", "https://youtu.be/abcdefghijk", "Morrowind Lo-Fi"]);
    expect(stdout).toContain("Saved: Morrowind Lo-Fi");
    expect(stderr).toBe("");
  });

  test("interactive delete can confirm without yes flag", async () => {
    const { code, stdout, stderr } = await runCli(["delete", "Morrowind"], {
      stdin: interactive("yes\n"),
      pickerFactory: () => new ScriptedPicker([]),
    });

    expect(code).toBe(0);
    expect(service.calls).toContainEqual(["delete", "Morrowind", false]);
    expect(stdout).toContain("Deleted: Morrowind Lo-Fi");
    expect(stderr).toBe("");
  });

  test("interactive delete cancels on anything but yes", async () => {
    const { code, stdout } = await runCli(["delete", "Morrowind"], { stdin: interactive("n\n") });

    expect(code).toBe(0);
    expect(stdout).toContain("Deletion cancelled.");
    expect(service.calls).toEqual([]);
  });

  test("new commands are not mistaken for station queries", () => {
    expect(normalizeArgv(["search", "morr"])).toEqual(["search", "morr"]);
    expect(normalizeArgv(["restart"])).toEqual(["restart"]);
    expect(normalizeArgv(["morr"])).toEqual(["play", "morr"]);
  });

  test("search prints matches without playing", async () => {
    const { code, stdout, stderr } = await runCli(["search", "morrowind"]);

    expect(code).toBe(ExitCode.OK);
    expect(stdout).toBe("Morrowind Lo-Fi\n");
    expect(stderr).toBe("");
    expect(service.calls).toContainEqual(["search", "morrowind", false]);
    expect(service.calls).not.toContainEqual(["play", "morrowind", false]);
  });

  test("search json is one versioned document", async () => {
    const { code, stdout } = await runCli(["search", "morrowind", "--json"]);

    const payload = JSON.parse(stdout);
    expect(code).toBe(ExitCode.OK);
    expect(payload.schema_version).toBe(2);
    expect(payload.query).toBe("morrowind");
    expect(payload.stations.map((item: { name: string }) => item.name)).toEqual(["Morrowind Lo-Fi"]);
    expect("last_played_at" in payload.stations[0]).toBe(true);
  });

  test("search with no match succeeds quietly", async () => {
    const { code, stdout, stderr } = await runCli(["search", "nothing", "--json"]);

    expect(code).toBe(ExitCode.OK);
    expect(JSON.parse(stdout).stations).toEqual([]);
    expect(stderr).toBe("");

    const plain = await runCli(["search", "nothing"]);
    expect(plain.code).toBe(ExitCode.OK);
    expect(plain.stdout).toBe("");
  });

  test("search exact is forwarded", async () => {
    await runCli(["search", "Morrowind Lo-Fi", "--exact"]);
    expect(service.calls).toContainEqual(["search", "Morrowind Lo-Fi", true]);
  });

  test("restart reports playback state", async () => {
    service.playbackStatus = {
      state: "playing",
      youtubeId: station.youtubeId,
      stationName: station.name,
      kind: station.kind,
      paused: false,
      startedAt: "2026-08-18T18:00:00Z",
    };

    const { code, stdout, stderr } = await runCli(["restart"]);

    expect(code).toBe(ExitCode.OK);
    expect(service.calls).toContainEqual(["restart"]);
    expect(stdout).toBe("Playing: Morrowind Lo-Fi\n");
    expect(stderr).toBe("");
  });

  test("restart on a live station fails with a playback status", async () => {
    service.restartError = new PlayerError("A live station cannot start over");

    const { code, stdout, stderr } = await runCli(["restart"]);

    expect(code).toBe(ExitCode.OPERATION_FAILED);
    expect(stdout).toBe("");
    expect(stderr).toContain("cannot start over");
  });

  test("agent help documents the new commands", async () => {
    const { stdout } = await runCli(["--agent-help"]);

    expect(stdout).toContain("search");
    expect(stdout).toContain("restart");
    expect(stdout).toContain('"schema_version": 2');
  });
});

describe("argument parsing matches argparse", () => {
  const parse = (argv: string[]) => parseArguments(normalizeArgv(argv));

  const failure = (argv: string[]) => {
    const parsed = parse(argv);
    if (parsed.kind !== "exit") {
      throw new Error(`expected ${JSON.stringify(argv)} to fail`);
    }
    return parsed;
  };

  test("a unique prefix of a global option is accepted", () => {
    const parsed = parse(["--no-int", "list"]);
    expect(parsed.kind === "args" && parsed.args.noInteractive).toBe(true);
  });

  test("any unique prefix works, down to one letter when nothing else shares it", () => {
    const short = parse(["--n", "list"]);
    expect(short.kind === "args" && short.args.noInteractive).toBe(true);
    const json = parse(["list", "--js"]);
    expect(json.kind === "args" && json.args.json).toBe(true);
  });

  test("--name accepts the = form and a value after the positional", () => {
    const parsed = parse(["add", "https://youtu.be/abcdefghijk", "--name=Bar"]);
    expect(parsed.kind === "args" && parsed.args.name).toBe("Bar");
    expect(parsed.kind === "args" && parsed.args.url).toBe("https://youtu.be/abcdefghijk");
    const flipped = parse(["add", "--name", "Bar", "https://youtu.be/abcdefghijk"]);
    expect(flipped.kind === "args" && flipped.args.url).toBe("https://youtu.be/abcdefghijk");
  });

  test("a missing option value reports expected one argument", () => {
    const result = failure(["add", "--name"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("argument --name: expected one argument");
    expect(result.stderr).toStartWith("usage: traumajunkee-radio add [-h] [--name NAME] [URL]");
  });

  test("a missing required positional reports the subcommand usage", () => {
    const result = failure(["play"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("the following arguments are required: QUERY");
  });

  test("a flag given a value is rejected", () => {
    const result = failure(["play", "--exact=1", "foo"]);
    expect(result.stderr).toContain("argument --exact: ignored explicit argument '1'");
  });

  test("unknown options are reported by the top level parser", () => {
    const result = failure(["list", "--bogus"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("traumajunkee-radio: error: unrecognized arguments: --bogus");
    expect(result.stderr).toStartWith("usage: traumajunkee-radio [-h] [--no-interactive]");
  });

  test("an unknown command word becomes a play query, but a bad explicit choice is rejected", () => {
    const play = parse(["zzzz"]);
    expect(play.kind === "args" && play.args.command).toBe("play");
    const bad = failure(["--no-interactive", "--", "bogus"]);
    expect(bad.code).toBe(2);
  });

  test("a second run of positionals after an option is an unrecognized argument", () => {
    const result = failure(["play", "a", "--exact", "b"]);
    expect(result.stderr).toContain("unrecognized arguments: b");
  });

  test("-- ends option parsing", () => {
    const parsed = parse(["play", "--", "-x"]);
    expect(parsed.kind === "args" && parsed.args.query).toEqual(["-x"]);
  });

  test("a subcommand -h prints its own help and exits 0", () => {
    const parsed = parse(["delete", "-h"]);
    expect(parsed.kind === "exit" && parsed.code).toBe(0);
    expect(parsed.kind === "exit" && parsed.stdout).toStartWith("usage: traumajunkee-radio delete [-h] [--yes] [--exact] QUERY [QUERY ...]");
  });
});

describe("pythonJson", () => {
  test("sorts keys and uses Python's separators", () => {
    expect(pythonJson({ b: 1, a: [1, 2, { z: null, y: true }], c: "é" })).toBe('{"a": [1, 2, {"y": true, "z": null}], "b": 1, "c": "é"}');
  });

  test("empty containers and nested empties match json.dumps", () => {
    expect(pythonJson({ stations: [], x: {} })).toBe('{"stations": [], "x": {}}');
  });
});
