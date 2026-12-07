import { spawn } from "node:child_process";
import { closeSync, openSync, unlinkSync } from "node:fs";

import { DependencyError, NotFoundError, PlayerError } from "./errors.js";
import { MpvClient, type PlayerClient } from "./mpv-client.js";
import {
  statusFromRuntime,
  stoppedStatus,
  type PlaybackStatus,
  type RuntimeState,
  type Station,
} from "./models.js";
import type { AppPaths } from "./paths.js";
import { findExecutable, runProcess } from "./process.js";
import { RuntimeStore } from "./storage.js";

export function utcNow(): string {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** The slice of a child process the controller needs. Tests supply fakes. */
export interface PlayerProcess {
  readonly pid: number | undefined;
  /** Exit code once the process has ended, null while it runs. A signal death reports a negative code. */
  readonly exitCode: number | null;
  kill(signal?: NodeJS.Signals): boolean;
  unref(): void;
}

export interface SpawnOptions {
  detached: boolean;
  stdio: ["ignore", number, number];
}

/** The mpv launch seam. Receives the whole command line, never a shell string. */
export type SpawnFactory = (command: readonly string[], options: SpawnOptions) => PlayerProcess;

function nodeSpawn(command: readonly string[], options: SpawnOptions): PlayerProcess {
  const [executable, ...args] = command as [string, ...string[]];
  const child = spawn(executable, args, options);
  let exitCode: number | null = null;
  child.once("exit", (code, signal) => {
    exitCode = code ?? (signal ? -1 : 0);
  });
  child.once("error", () => {
    exitCode = exitCode ?? -1;
  });
  return {
    get pid() {
      return child.pid;
    },
    get exitCode() {
      return exitCode;
    },
    kill: (signal) => child.kill(signal),
    unref: () => child.unref(),
  };
}

/** Process table seam: is the player (and not a recycled PID) still alive, and how to signal it. */
export interface ProcessProbe {
  isPlayerAlive(runtime: RuntimeState, socketPath: string): Promise<boolean>;
  signal(pid: number, signal: NodeJS.Signals): void;
}

export const systemProcessProbe: ProcessProbe = {
  async isPlayerAlive(runtime, socketPath) {
    try {
      const result = await runProcess("ps", ["-p", String(runtime.pid), "-o", "command="]);
      return result.status === 0 && result.stdout.includes(`--input-ipc-server=${socketPath}`);
    } catch {
      return false;
    }
  },
  signal(pid, signal) {
    process.kill(pid, signal);
  },
};

export interface PlayerControl {
  status(): Promise<PlaybackStatus>;
  start(station: Station, media: string): Promise<PlaybackStatus>;
  pause(): Promise<PlaybackStatus>;
  resume(): Promise<PlaybackStatus>;
  restart(): Promise<PlaybackStatus>;
  stop(): Promise<PlaybackStatus>;
}

export interface PlayerControllerOptions {
  runtimeStore?: RuntimeStore;
  executable?: string;
  startupTimeoutMs?: number;
  /** How long each stage of stop() waits: after the quit command, after SIGTERM, after SIGKILL. */
  stopTimeoutMs?: number;
  clock?: () => string;
  clientFactory?: (socketPath: string) => PlayerClient;
  spawnFactory?: SpawnFactory;
  processProbe?: ProcessProbe;
  sleep?: (milliseconds: number) => Promise<void>;
}

export class PlayerController implements PlayerControl {
  readonly paths: AppPaths;
  readonly runtimeStore: RuntimeStore;
  private readonly executable: string;
  private readonly startupTimeoutMs: number;
  private readonly stopTimeoutMs: number;
  private readonly clock: () => string;
  private readonly clientFactory: (socketPath: string) => PlayerClient;
  private readonly spawnFactory: SpawnFactory;
  private readonly processProbe: ProcessProbe;
  private readonly sleep: (milliseconds: number) => Promise<void>;

  constructor(paths: AppPaths, options: PlayerControllerOptions = {}) {
    this.paths = paths;
    this.runtimeStore = options.runtimeStore ?? new RuntimeStore(paths);
    this.executable = options.executable ?? "mpv";
    this.startupTimeoutMs = options.startupTimeoutMs ?? 8000;
    this.stopTimeoutMs = options.stopTimeoutMs ?? 5000;
    this.clock = options.clock ?? utcNow;
    this.clientFactory = options.clientFactory ?? ((socketPath) => new MpvClient(socketPath));
    this.spawnFactory = options.spawnFactory ?? nodeSpawn;
    this.processProbe = options.processProbe ?? systemProcessProbe;
    this.sleep = options.sleep ?? sleep;
  }

  private resolvedExecutable(): string {
    const resolved = findExecutable(this.executable);
    if (!resolved) {
      throw new DependencyError("mpv is required but was not found. Install it with: brew install mpv");
    }
    return resolved;
  }

  buildCommand(station: Station, media: string): string[] {
    const command = [
      this.resolvedExecutable(),
      "--no-video",
      "--audio-display=no",
      "--terminal=no",
      "--input-terminal=no",
      `--input-ipc-server=${this.paths.socket}`,
      `--config-dir=${this.paths.mpvDir}`,
      `--watch-later-directory=${this.paths.watchLaterDir}`,
      `--force-media-title=${station.name}`,
      "--input-media-keys=yes",
      "--macos-app-activation-policy=accessory",
    ];
    if (station.kind === "downloaded") {
      command.push("--loop-file=inf", "--save-position-on-quit=yes", "--resume-playback=yes");
    } else {
      command.push("--ytdl-format=bestaudio/best", "--resume-playback=no");
    }
    command.push(media);
    return command;
  }

  private client(): PlayerClient {
    return this.clientFactory(this.paths.socket);
  }

  private clearStaleState(): void {
    this.runtimeStore.clear();
    try {
      unlinkSync(this.paths.socket);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  async status(): Promise<PlaybackStatus> {
    const runtime = this.runtimeStore.read();
    if (runtime === null) {
      return stoppedStatus();
    }
    let paused: boolean;
    try {
      paused = Boolean(await this.client().command(["get_property", "pause"]));
    } catch (error) {
      if (!(error instanceof PlayerError)) {
        throw error;
      }
      this.clearStaleState();
      return stoppedStatus();
    }
    return statusFromRuntime(runtime, paused);
  }

  async start(station: Station, media: string): Promise<PlaybackStatus> {
    if ((await this.status()).state !== "stopped") {
      await this.stop();
    }
    this.paths.ensurePlaybackDirs();
    try {
      unlinkSync(this.paths.socket);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    const command = this.buildCommand(station, media);
    let processHandle: PlayerProcess;
    const logDescriptor = openSync(this.paths.log, "a");
    try {
      processHandle = this.spawnFactory(command, {
        detached: true,
        stdio: ["ignore", logDescriptor, logDescriptor],
      });
    } catch (error) {
      this.clearStaleState();
      throw new PlayerError(`Could not start mpv: ${(error as Error).message}`);
    } finally {
      closeSync(logDescriptor);
    }
    processHandle.unref();

    const runtime: RuntimeState = {
      youtube_id: station.youtubeId,
      station_name: station.name,
      kind: station.kind,
      pid: processHandle.pid ?? 0,
      socket_path: this.paths.socket,
      started_at: this.clock(),
      state: "starting",
    };
    this.runtimeStore.write(runtime);
    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (processHandle.exitCode !== null) {
        this.clearStaleState();
        throw new PlayerError(`mpv exited before playback started. See the log at ${this.paths.log}`);
      }
      let paused: boolean;
      try {
        paused = Boolean(await this.client().command(["get_property", "pause"]));
      } catch (error) {
        if (!(error instanceof PlayerError)) {
          throw error;
        }
        await this.sleep(50);
        continue;
      }
      const running: RuntimeState = { ...runtime, state: paused ? "paused" : "playing" };
      this.runtimeStore.write(running);
      return statusFromRuntime(running, paused);
    }

    processHandle.kill("SIGTERM");
    const graceDeadline = Date.now() + 1000;
    while (processHandle.exitCode === null && Date.now() < graceDeadline) {
      await this.sleep(20);
    }
    if (processHandle.exitCode === null) {
      processHandle.kill("SIGKILL");
    }
    this.clearStaleState();
    throw new PlayerError(`mpv did not create its control socket. See the log at ${this.paths.log}`);
  }

  private activeRuntime(): RuntimeState {
    const runtime = this.runtimeStore.read();
    if (runtime === null) {
      throw new NotFoundError("No traumajunkee-radio station is currently playing");
    }
    return runtime;
  }

  async pause(): Promise<PlaybackStatus> {
    const runtime = this.activeRuntime();
    await this.client().command(["set_property", "pause", true]);
    const updated: RuntimeState = { ...runtime, state: "paused" };
    this.runtimeStore.write(updated);
    return statusFromRuntime(updated, true);
  }

  async resume(): Promise<PlaybackStatus> {
    const runtime = this.activeRuntime();
    await this.client().command(["set_property", "pause", false]);
    const updated: RuntimeState = { ...runtime, state: "playing" };
    this.runtimeStore.write(updated);
    return statusFromRuntime(updated, false);
  }

  async restart(): Promise<PlaybackStatus> {
    const runtime = this.activeRuntime();
    if (runtime.kind === "live") {
      throw new PlayerError("A live station cannot start over");
    }
    const client = this.client();
    await client.command(["seek", 0, "absolute"]);
    await client.command(["set_property", "pause", false]);
    const updated: RuntimeState = { ...runtime, state: "playing" };
    this.runtimeStore.write(updated);
    return statusFromRuntime(updated, false);
  }

  private signalPlayer(pid: number, signal: NodeJS.Signals): void {
    try {
      this.processProbe.signal(pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") {
        return;
      }
      throw new PlayerError(`Could not stop the background player: ${(error as Error).message}`);
    }
  }

  /** Polls until the player process is gone or `timeoutMs` has passed. Returns whether it is gone. */
  private async waitForExit(runtime: RuntimeState, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    let alive = await this.processProbe.isPlayerAlive(runtime, this.paths.socket);
    while (alive && Date.now() < deadline) {
      await this.sleep(50);
      alive = await this.processProbe.isPlayerAlive(runtime, this.paths.socket);
    }
    return !alive;
  }

  /**
   * Stops the player and reports stopped only once its process is gone. The ladder is the
   * quit command, then SIGTERM, then SIGKILL, each given `stopTimeoutMs` to take effect.
   */
  async stop(): Promise<PlaybackStatus> {
    const runtime = this.runtimeStore.read();
    if (runtime === null) {
      try {
        unlinkSync(this.paths.socket);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
      return stoppedStatus();
    }
    let termSent = false;
    try {
      await this.client().command(["quit"]);
    } catch (error) {
      if (!(error instanceof PlayerError)) {
        throw error;
      }
      if (await this.processProbe.isPlayerAlive(runtime, this.paths.socket)) {
        this.signalPlayer(runtime.pid, "SIGTERM");
        termSent = true;
      }
    }
    let gone = await this.waitForExit(runtime, this.stopTimeoutMs);
    if (!gone && !termSent) {
      this.signalPlayer(runtime.pid, "SIGTERM");
      termSent = true;
      gone = await this.waitForExit(runtime, this.stopTimeoutMs);
    }
    if (!gone) {
      this.signalPlayer(runtime.pid, "SIGKILL");
      gone = await this.waitForExit(runtime, this.stopTimeoutMs);
    }
    if (!gone) {
      throw new PlayerError(`The background player (process ${runtime.pid}) did not stop`);
    }
    this.clearStaleState();
    return stoppedStatus();
  }
}
