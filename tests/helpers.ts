import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import type { RadioService } from "../src/app.js";
import { PlayerError } from "../src/errors.js";
import type { PlayerClient } from "../src/mpv-client.js";
import { Station, type PlaybackStatus } from "../src/models.js";
import type { PlayerProcess, SpawnFactory, SpawnOptions } from "../src/player.js";
import type { PlayerControl } from "../src/player.js";
import type { Picker, PickerItem, PickerResult, SelectOptions } from "../src/picker.js";
import type { SourceInfo, YouTubeSource } from "../src/youtube.js";
import { AppPaths } from "../src/paths.js";

export class TempRoots {
  private roots: string[] = [];

  make(): string {
    const root = mkdtempSync(path.join(os.tmpdir(), "tjr-test-"));
    this.roots.push(root);
    return root;
  }

  paths(): AppPaths {
    return AppPaths.forTest(this.make());
  }

  cleanup(): void {
    for (const root of this.roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  }
}

export function writeExecutable(target: string, source: string): string {
  writeFileSync(target, source, "utf8");
  chmodSync(target, 0o755);
  return target;
}

/** A script run by Node, the way the CLI's real subprocess boundary behaves. */
export function nodeExecutable(body: string): string {
  return `#!/usr/bin/env node\n${body}`;
}

export function withTimeout<T>(promise: Promise<T>, milliseconds: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), milliseconds);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export interface Deferred<T = void> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export async function waitUntil(condition: () => boolean, milliseconds = 3000, label = "condition"): Promise<void> {
  const deadline = Date.now() + milliseconds;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }
    await sleep(5);
  }
}

export function downloadedStation(
  name: string,
  youtubeId: string,
  options: { lastPlayedAt?: string | null; now?: string; audioFilename?: string } = {},
): Station {
  const saved = Station.downloaded({
    youtubeId,
    name,
    canonicalUrl: `https://www.youtube.com/watch?v=${youtubeId}`,
    audioFilename: options.audioFilename ?? `${youtubeId}.webm`,
    sourceTitle: name,
    now: options.now ?? "2026-08-18T18:00:00Z",
  });
  return options.lastPlayedAt ? saved.withLastPlayed(options.lastPlayedAt) : saved;
}

export function liveStation(name: string, youtubeId: string, now = "2026-08-18T17:00:00Z"): Station {
  return Station.live({
    youtubeId,
    name,
    canonicalUrl: `https://www.youtube.com/watch?v=${youtubeId}`,
    liveStatus: "is_live",
    sourceTitle: name,
    now,
  });
}

export function playing(station: Station, paused = false): PlaybackStatus {
  return {
    state: paused ? "paused" : "playing",
    youtubeId: station.youtubeId,
    stationName: station.name,
    kind: station.kind,
    paused,
    startedAt: "2026-08-18T18:00:00Z",
  };
}

export function stationNames(stations: readonly Station[]): string[] {
  return stations.map((station) => station.name);
}

// ---- fakes shared by several suites -------------------------------------------------------

export class FakeMpvClient implements PlayerClient {
  commands: unknown[][] = [];
  paused = false;
  available = true;

  async command(command: readonly unknown[]): Promise<unknown> {
    if (!this.available) {
      throw new PlayerError("fake player unavailable");
    }
    this.commands.push([...command]);
    if (command[0] === "get_property" && command[1] === "pause") {
      return this.paused;
    }
    if (command[0] === "set_property" && command[1] === "pause") {
      this.paused = Boolean(command[2]);
    }
    return null;
  }
}

export class FakeProcess implements PlayerProcess {
  pid: number | undefined;
  exitCode: number | null;
  signals: string[] = [];
  unrefCalled = false;

  constructor(options: { pid?: number; exitCode?: number | null } = {}) {
    this.pid = options.pid ?? 321;
    this.exitCode = options.exitCode ?? null;
  }

  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal ?? "SIGTERM");
    this.exitCode = signal === "SIGKILL" ? -9 : -15;
    return true;
  }

  unref(): void {
    this.unrefCalled = true;
  }
}

export class FakeSpawn {
  readonly process: FakeProcess;
  calls: Array<{ command: readonly string[]; options: SpawnOptions }> = [];

  constructor(process: FakeProcess = new FakeProcess()) {
    this.process = process;
  }

  factory: SpawnFactory = (command, options) => {
    this.calls.push({ command, options });
    return this.process;
  };
}

export class FakeYouTubeClient implements YouTubeSource {
  sources = new Map<string, SourceInfo>();
  downloadCalls: SourceInfo[] = [];
  /** When set, download() waits on this before writing the file. */
  downloadGate: Promise<void> | null = null;
  onDownloadStarted: (() => void) | null = null;
  /** Names each download uniquely instead of `<id>.webm`, so a loser's file is an orphan. */
  uniqueFilenames = false;
  private counter = 0;

  constructor(private readonly writeAudio: (filename: string) => void) {}

  setSource(url: string, args: { youtubeId: string; status: string; title: string }): SourceInfo {
    const source: SourceInfo = {
      youtubeId: args.youtubeId,
      canonicalUrl: `https://www.youtube.com/watch?v=${args.youtubeId}`,
      title: args.title,
      liveStatus: args.status,
    };
    this.sources.set(url, source);
    this.sources.set(source.canonicalUrl, source);
    return source;
  }

  async inspect(url: string): Promise<SourceInfo> {
    const source = this.sources.get(url);
    if (!source) {
      throw new Error(`fake youtube has no source for ${url}`);
    }
    return source;
  }

  async download(source: SourceInfo, _audioDir: string): Promise<string> {
    this.downloadCalls.push(source);
    this.onDownloadStarted?.();
    if (this.downloadGate) {
      await this.downloadGate;
    }
    this.counter += 1;
    const filename = this.uniqueFilenames ? `${source.youtubeId}.${this.counter}.webm` : `${source.youtubeId}.webm`;
    this.writeAudio(filename);
    return filename;
  }
}

export class FakePlayer implements PlayerControl {
  current: PlaybackStatus = {
    state: "stopped",
    youtubeId: null,
    stationName: null,
    kind: null,
    paused: false,
    startedAt: null,
  };
  events: string[] = [];
  startError: Error | null = null;
  restartError: Error | null = null;

  async start(station: Station, _media: string): Promise<PlaybackStatus> {
    this.events.push(`start:${station.name}`);
    if (this.startError) {
      throw this.startError;
    }
    this.current = {
      state: "playing",
      youtubeId: station.youtubeId,
      stationName: station.name,
      kind: station.kind,
      paused: false,
      startedAt: "2026-08-18T18:00:00Z",
    };
    return this.current;
  }

  async stop(): Promise<PlaybackStatus> {
    this.events.push("stop");
    this.current = { ...this.current, state: "stopped", youtubeId: null, stationName: null, kind: null, paused: false, startedAt: null };
    return this.current;
  }

  async pause(): Promise<PlaybackStatus> {
    this.events.push("pause");
    this.current = { ...this.current, state: "paused", paused: true };
    return this.current;
  }

  async resume(): Promise<PlaybackStatus> {
    this.events.push("resume");
    this.current = { ...this.current, state: "playing", paused: false };
    return this.current;
  }

  async restart(): Promise<PlaybackStatus> {
    this.events.push("restart");
    if (this.restartError) {
      throw this.restartError;
    }
    this.current = { ...this.current, state: "playing", paused: false };
    return this.current;
  }

  async status(): Promise<PlaybackStatus> {
    return this.current;
  }
}

/** A picker driven by a script. An entry is a label, null to cancel, or { key } for an accelerator. */
export type PickerStep = string | null | { key: string };

export class ScriptedPicker implements Picker {
  menus: PickerItem[][] = [];
  prompts: string[] = [];
  headers: Array<string | null | undefined> = [];
  expected: string[][] = [];
  previews: boolean[] = [];

  constructor(private readonly selections: PickerStep[]) {}

  async select(items: readonly PickerItem[], prompt: string, options: SelectOptions = {}): Promise<PickerResult | null> {
    const available = [...items];
    this.menus.push(available);
    this.prompts.push(prompt);
    this.headers.push(options.header);
    this.expected.push([...(options.expect ?? [])]);
    this.previews.push(options.preview === true);
    const wanted = this.selections.shift();
    if (wanted === undefined) {
      throw new Error("ScriptedPicker ran out of selections; end every script with Quit or null");
    }
    if (wanted === null) {
      return null;
    }
    if (typeof wanted === "object") {
      return { item: null, key: wanted.key };
    }
    const item = available.find((entry) => entry.label === wanted);
    if (!item) {
      throw new Error(`ScriptedPicker found no item labelled ${wanted}`);
    }
    return { item, key: "" };
  }

  labels(menu = 0): string[] {
    return (this.menus[menu] ?? []).map((item) => item.label);
  }
}

/** A fake unix-socket mpv. Replies to every command with `reply(command)`, like a player that is up. */
export async function startFakeMpvSocket(socketPath: string, reply: (command: unknown[]) => unknown): Promise<net.Server> {
  const server = net.createServer((connection) => {
    let buffer = "";
    connection.setEncoding("utf8");
    connection.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf("\n");
        const request = JSON.parse(line) as { command: unknown[]; request_id: number };
        connection.write(`${JSON.stringify({ error: "success", data: reply(request.command), request_id: request.request_id })}\n`);
      }
    });
    connection.on("error", () => undefined);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  return server;
}

export function closeServer(server: net.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

export type ServiceLike = Pick<
  RadioService,
  "listStations" | "play" | "add" | "status" | "pause" | "resume" | "restart" | "stop" | "search" | "rename" | "delete"
>;
