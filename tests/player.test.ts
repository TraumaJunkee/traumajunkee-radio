import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";

import { DependencyError, NotFoundError, PlayerError } from "../src/errors.js";
import { MpvClient } from "../src/mpv-client.js";
import { Station, type RuntimeState } from "../src/models.js";
import { AppPaths } from "../src/paths.js";
import { PlayerController, systemProcessProbe, type ProcessProbe } from "../src/player.js";
import { RuntimeStore } from "../src/storage.js";
import {
  FakeMpvClient,
  FakeProcess,
  FakeSpawn,
  TempRoots,
  closeServer,
  sleep,
  startFakeMpvSocket,
  waitUntil,
  withTimeout,
  writeExecutable,
} from "./helpers.js";

const roots = new TempRoots();
const spawned: ChildProcess[] = [];

afterEach(() => {
  for (const child of spawned.splice(0)) {
    child.kill("SIGKILL");
  }
  roots.cleanup();
});

const FIXTURE_RUNTIME = path.join(import.meta.dir, "fixtures", "runtime", "playing.json");

describe("MpvClientTests", () => {
  const serveRaw = (socketPath: string, reply: string): Promise<net.Server> => {
    const server = net.createServer((connection) => {
      connection.setEncoding("utf8");
      connection.once("data", (request: string) => {
        connection.write(reply);
        connection.pipe(connection);
        void request;
      });
      connection.on("error", () => undefined);
    });
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => resolve(server));
    });
  };

  test("command matches reply by request id while ignoring events", async () => {
    const paths = roots.paths();
    paths.ensureCacheDir();
    const received: string[] = [];
    const server = net.createServer((connection) => {
      connection.setEncoding("utf8");
      connection.on("data", (chunk: string) => {
        received.push(chunk);
        connection.write(
          '{"error":"success","data":"wrong reply","request_id":999}\n' +
            '{"event":"start-file","playlist_entry_id":1}\n' +
            '{"error":"success","data":false,"request_id":1}\n',
        );
      });
      connection.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => server.listen(paths.socket, resolve));

    try {
      const result = await new MpvClient(paths.socket).command(["get_property", "pause"]);

      expect(result).toBe(false);
      expect(received.join("").endsWith("\n")).toBe(true);
      expect(JSON.parse(received.join(""))).toEqual({ command: ["get_property", "pause"], request_id: 1 });
    } finally {
      await closeServer(server);
    }
  });

  test("a rejected command becomes a PlayerError", async () => {
    const paths = roots.paths();
    paths.ensureCacheDir();
    const server = await serveRaw(paths.socket, '{"error":"property unavailable","request_id":1}\n');
    try {
      await expect(new MpvClient(paths.socket).command(["get_property", "nope"])).rejects.toBeInstanceOf(PlayerError);
    } finally {
      await closeServer(server);
    }
  });

  test("a missing socket becomes a PlayerError", async () => {
    const paths = roots.paths();
    await expect(new MpvClient(paths.socket).command(["quit"])).rejects.toBeInstanceOf(PlayerError);
  });

  test("a player that never answers times out as a PlayerError", async () => {
    const paths = roots.paths();
    paths.ensureCacheDir();
    const server = net.createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(paths.socket, resolve));
    try {
      const started = Date.now();
      await expect(new MpvClient(paths.socket, { timeoutMs: 150 }).command(["quit"])).rejects.toBeInstanceOf(PlayerError);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      await closeServer(server);
    }
  });

  test("a player that hangs up without answering is a PlayerError", async () => {
    const paths = roots.paths();
    paths.ensureCacheDir();
    const server = net.createServer((connection) => connection.end());
    await new Promise<void>((resolve) => server.listen(paths.socket, resolve));
    try {
      await expect(new MpvClient(paths.socket).command(["quit"])).rejects.toBeInstanceOf(PlayerError);
    } finally {
      await closeServer(server);
    }
  });
});

class FakeProbe implements ProcessProbe {
  alive = true;
  signals: Array<{ pid: number; signal: NodeJS.Signals; at: number }> = [];
  onSignal: ((signal: NodeJS.Signals) => void) | null = null;

  async isPlayerAlive(): Promise<boolean> {
    return this.alive;
  }

  signal(pid: number, signal: NodeJS.Signals): void {
    this.signals.push({ pid, signal, at: Date.now() });
    this.onSignal?.(signal);
  }
}

describe("PlayerControllerTests", () => {
  let root: string;
  let paths: AppPaths;
  let runtimeStore: RuntimeStore;
  let fakeMpv: string;
  let client: FakeMpvClient;
  let spawnFake: FakeSpawn;
  let controller: PlayerController;
  let probe: FakeProbe;
  let downloaded: Station;
  let live: Station;

  const runtimeState = (overrides: Partial<RuntimeState> = {}): RuntimeState => ({
    youtube_id: "abcdefghijk",
    station_name: "Morrowind Lo-Fi",
    kind: "downloaded",
    pid: 321,
    socket_path: paths.socket,
    started_at: "2026-08-18T18:00:00Z",
    state: "playing",
    ...overrides,
  });

  beforeEach(() => {
    root = roots.make();
    paths = AppPaths.forTest(root);
    runtimeStore = new RuntimeStore(paths);
    fakeMpv = writeExecutable(path.join(root, "mpv"), "#!/bin/sh\nexit 0\n");
    client = new FakeMpvClient();
    spawnFake = new FakeSpawn();
    probe = new FakeProbe();
    controller = new PlayerController(paths, {
      runtimeStore,
      executable: fakeMpv,
      startupTimeoutMs: 200,
      stopTimeoutMs: 150,
      clock: () => "2026-08-18T18:00:00Z",
      clientFactory: () => client,
      spawnFactory: spawnFake.factory,
      processProbe: probe,
    });
    downloaded = Station.downloaded({
      youtubeId: "abcdefghijk",
      name: "Morrowind Lo-Fi",
      canonicalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      audioFilename: "abcdefghijk.webm",
      sourceTitle: "Morrowind",
      now: "2026-08-18T17:00:00Z",
    });
    live = Station.live({
      youtubeId: "lmnopqrstuv",
      name: "Claude FM",
      canonicalUrl: "https://www.youtube.com/watch?v=lmnopqrstuv",
      liveStatus: "is_live",
      sourceTitle: "Claude FM",
      now: "2026-08-18T17:00:00Z",
    });
  });

  test("local command loops resumes and uses private paths", () => {
    const media = path.join(paths.audioDir, "abcdefghijk.webm");

    const args = controller.buildCommand(downloaded, media);

    expect(args).toContain("--no-video");
    expect(args).toContain("--loop-file=inf");
    expect(args).toContain("--save-position-on-quit=yes");
    expect(args).toContain(`--input-ipc-server=${paths.socket}`);
    expect(args).toContain(`--watch-later-directory=${paths.watchLaterDir}`);
    expect(args).toContain("--force-media-title=Morrowind Lo-Fi");
    expect(args.at(-1)).toBe(media);
  });

  test("live command uses audio only ytdl without looping", () => {
    const args = controller.buildCommand(live, live.canonicalUrl);

    expect(args).toContain("--ytdl-format=bestaudio/best");
    expect(args).not.toContain("--loop-file=inf");
    expect(args).not.toContain("--save-position-on-quit=yes");
    expect(args.at(-1)).toBe(live.canonicalUrl);
  });

  test("start detaches and ipc controls playback", async () => {
    probe.onSignal = null;
    // After the quit command the fake player process is gone.
    const originalCommand = client.command.bind(client);
    client.command = async (command) => {
      const result = await originalCommand(command);
      if (command[0] === "quit") {
        probe.alive = false;
      }
      return result;
    };

    const status = await controller.start(downloaded, path.join(paths.audioDir, "abcdefghijk.webm"));

    const launch = spawnFake.calls[0] as (typeof spawnFake.calls)[number];
    expect(launch.options.detached).toBe(true);
    expect(launch.options.stdio[0]).toBe("ignore");
    expect(spawnFake.process.unrefCalled).toBe(true);
    expect(launch.command[0]).toBe(fakeMpv);
    expect(status.state).toBe("playing");
    expect(status.stationName).toBe("Morrowind Lo-Fi");
    expect((await controller.status()).state).toBe("playing");

    expect((await controller.pause()).state).toBe("paused");
    expect((await controller.status()).state).toBe("paused");
    expect((await controller.resume()).state).toBe("playing");

    const stopped = await controller.stop();
    expect(stopped.state).toBe("stopped");
    expect(client.commands).toContainEqual(["quit"]);
    expect(runtimeStore.read()).toBeNull();
  });

  test("ISC-13: current.json written by the TS player has the same fields and bytes as 0.2.0's", async () => {
    await controller.start(downloaded, path.join(paths.audioDir, "abcdefghijk.webm"));

    const written = JSON.parse(readFileSync(paths.runtime, "utf8")) as Record<string, unknown>;
    const fixture = JSON.parse(readFileSync(FIXTURE_RUNTIME, "utf8")) as Record<string, unknown>;

    expect(Object.keys(written)).toEqual(Object.keys(fixture));
    expect(written).toEqual({
      youtube_id: "abcdefghijk",
      station_name: "Morrowind Lo-Fi",
      kind: "downloaded",
      pid: 321,
      socket_path: paths.socket,
      started_at: "2026-08-18T18:00:00Z",
      state: "playing",
    });
    for (const key of Object.keys(fixture)) {
      expect(typeof written[key]).toBe(typeof fixture[key]);
    }
    // Identical serialization means Python 0.2.0's reader and writer see the same bytes.
    const sameState = JSON.parse(readFileSync(FIXTURE_RUNTIME, "utf8")) as RuntimeState;
    const other = roots.paths();
    new RuntimeStore(other).write(sameState);
    expect(readFileSync(other.runtime).equals(readFileSync(FIXTURE_RUNTIME))).toBe(true);
  });

  test("ISC-13: a runtime file written by Python 0.2.0 is readable and stoppable", async () => {
    const other = roots.paths();
    other.ensureCacheDir();
    writeFileSync(other.runtime, readFileSync(FIXTURE_RUNTIME));
    const store = new RuntimeStore(other);
    const seen: unknown[][] = [];
    const stopper = new PlayerController(other, {
      runtimeStore: store,
      executable: fakeMpv,
      stopTimeoutMs: 100,
      clientFactory: () => ({
        command: async (command) => {
          seen.push([...command]);
          return null;
        },
      }),
      processProbe: { isPlayerAlive: async () => false, signal: () => undefined },
    });

    expect(store.read()?.pid).toBe(4242);
    expect((await stopper.stop()).state).toBe("stopped");
    expect(seen).toContainEqual(["quit"]);
    expect(store.read()).toBeNull();
  });

  test("restart seeks to the start and resumes", async () => {
    runtimeStore.write(runtimeState({ state: "paused" }));
    client.paused = true;

    const status = await controller.restart();

    expect(client.commands[0]).toEqual(["seek", 0, "absolute"]);
    expect(client.commands[1]).toEqual(["set_property", "pause", false]);
    expect(status.state).toBe("playing");
    expect(status.paused).toBe(false);
    expect(runtimeStore.read()?.state).toBe("playing");
  });

  test("restart refuses a live station without touching the player", async () => {
    runtimeStore.write(runtimeState({ youtube_id: live.youtubeId, station_name: live.name, kind: "live" }));

    await expect(controller.restart()).rejects.toBeInstanceOf(PlayerError);

    expect(client.commands).toEqual([]);
  });

  test("restart without an active player is not found", async () => {
    await expect(controller.restart()).rejects.toBeInstanceOf(NotFoundError);
  });

  test("stop is idempotent", async () => {
    expect((await controller.stop()).state).toBe("stopped");
    expect((await controller.stop()).state).toBe("stopped");
  });

  test("stop does not wait for stale socket after process exits", async () => {
    paths.ensureCacheDir();
    writeFileSync(paths.socket, "stale");
    runtimeStore.write(runtimeState({ pid: 999_999 }));
    probe.alive = false;
    let slept = 0;
    const quick = new PlayerController(paths, {
      runtimeStore,
      executable: fakeMpv,
      stopTimeoutMs: 5000,
      clientFactory: () => client,
      processProbe: probe,
      sleep: async () => {
        slept += 1;
      },
    });

    const started = Date.now();
    const status = await quick.stop();

    expect(status.state).toBe("stopped");
    expect(slept).toBe(0);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(runtimeStore.read()).toBeNull();
    expect(existsSync(paths.socket)).toBe(false);
    expect(probe.signals).toEqual([]);
  });

  test("status cleans stale runtime state and socket", async () => {
    paths.ensureCacheDir();
    writeFileSync(paths.socket, "stale");
    runtimeStore.write(runtimeState({ pid: 999_999 }));
    client.available = false;

    const status = await controller.status();

    expect(status.state).toBe("stopped");
    expect(runtimeStore.read()).toBeNull();
    expect(existsSync(paths.socket)).toBe(false);
  });

  test("missing executable names homebrew formula", async () => {
    const missing = new PlayerController(paths, {
      executable: path.join(root, "missing"),
      startupTimeoutMs: 100,
      clientFactory: () => client,
      spawnFactory: spawnFake.factory,
      processProbe: probe,
    });

    await expect(missing.start(downloaded, path.join(paths.audioDir, "abcdefghijk.webm"))).rejects.toThrow(/brew install mpv/);
    await expect(missing.start(downloaded, path.join(paths.audioDir, "abcdefghijk.webm"))).rejects.toBeInstanceOf(
      DependencyError,
    );
  });

  test("failed start does not retain runtime state", async () => {
    const failing = new PlayerController(paths, {
      runtimeStore,
      executable: fakeMpv,
      startupTimeoutMs: 100,
      clientFactory: () => client,
      spawnFactory: new FakeSpawn(new FakeProcess({ exitCode: 2 })).factory,
      processProbe: probe,
    });

    await expect(failing.start(downloaded, path.join(paths.audioDir, "abcdefghijk.webm"))).rejects.toBeInstanceOf(PlayerError);

    expect(runtimeStore.read()).toBeNull();
    expect(existsSync(paths.socket)).toBe(false);
  });

  test("a player whose socket never appears is killed and its state cleared", async () => {
    client.available = false;
    const stuck = new FakeProcess();
    const hung = new PlayerController(paths, {
      runtimeStore,
      executable: fakeMpv,
      startupTimeoutMs: 80,
      clientFactory: () => client,
      spawnFactory: new FakeSpawn(stuck).factory,
      processProbe: probe,
    });

    await expect(hung.start(downloaded, path.join(paths.audioDir, "abcdefghijk.webm"))).rejects.toThrow(/control socket/);

    expect(stuck.signals).toContain("SIGTERM");
    expect(runtimeStore.read()).toBeNull();
  });
});

describe("stop escalation (F2 defect 3)", () => {
  let paths: AppPaths;
  let fakeMpv: string;
  let runtimeStore: RuntimeStore;

  const make = (probe: ProcessProbe, quitWorks: boolean, stopTimeoutMs = 150): PlayerController => {
    const failingClient = new FakeMpvClient();
    failingClient.available = quitWorks;
    return new PlayerController(paths, {
      runtimeStore,
      executable: fakeMpv,
      stopTimeoutMs,
      clientFactory: () => failingClient,
      processProbe: probe,
    });
  };

  const writeRuntime = (pid: number): void =>
    runtimeStore.write({
      youtube_id: "abcdefghijk",
      station_name: "Morrowind Lo-Fi",
      kind: "downloaded",
      pid,
      socket_path: paths.socket,
      started_at: "2026-08-18T18:00:00Z",
      state: "playing",
    });

  beforeEach(() => {
    const root = roots.make();
    paths = AppPaths.forTest(root);
    runtimeStore = new RuntimeStore(paths);
    fakeMpv = writeExecutable(path.join(root, "mpv"), "#!/bin/sh\nexit 0\n");
  });

  test("ISC-17: a player that ignores SIGTERM gets SIGKILL once the stop timeout has passed", async () => {
    const probe = new (class implements ProcessProbe {
      alive = true;
      signals: Array<{ signal: NodeJS.Signals; at: number }> = [];
      async isPlayerAlive(): Promise<boolean> {
        return this.alive;
      }
      signal(_pid: number, signal: NodeJS.Signals): void {
        this.signals.push({ signal, at: Date.now() });
        if (signal === "SIGKILL") {
          this.alive = false;
        }
      }
    })();
    writeRuntime(777_777);
    const timeout = 200;

    const status = await make(probe, false, timeout).stop();

    expect(status.state).toBe("stopped");
    expect(probe.signals.map((entry) => entry.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    const term = probe.signals[0] as { at: number };
    const kill = probe.signals[1] as { at: number };
    expect(kill.at - term.at).toBeGreaterThanOrEqual(timeout - 10);
  });

  test("ISC-17: with a working IPC the order is quit, then SIGTERM after the timeout, then SIGKILL after another", async () => {
    const probe = new (class implements ProcessProbe {
      signals: Array<{ signal: NodeJS.Signals; at: number }> = [];
      async isPlayerAlive(): Promise<boolean> {
        return !this.signals.some((entry) => entry.signal === "SIGKILL");
      }
      signal(_pid: number, signal: NodeJS.Signals): void {
        this.signals.push({ signal, at: Date.now() });
      }
    })();
    writeRuntime(777_777);
    const timeout = 120;
    const started = Date.now();

    await make(probe, true, timeout).stop();

    expect(probe.signals.map((entry) => entry.signal)).toEqual(["SIGTERM", "SIGKILL"]);
    const term = probe.signals[0] as { at: number };
    const kill = probe.signals[1] as { at: number };
    expect(term.at - started).toBeGreaterThanOrEqual(timeout - 10);
    expect(kill.at - term.at).toBeGreaterThanOrEqual(timeout - 10);
  });

  test("ISC-17: a real child process that ignores SIGTERM is killed with SIGKILL", async () => {
    const socket = paths.socket;
    paths.ensureCacheDir();
    // The child's command line carries the socket flag, which is how the real probe
    // tells the player from a process that merely reused the PID.
    const child = spawn(
      process.execPath,
      ["-e", "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);", `--input-ipc-server=${socket}`],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    spawned.push(child);
    const exited = new Promise<NodeJS.Signals | null>((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
    await withTimeout(
      new Promise<void>((resolve) => child.stdout?.once("data", () => resolve())),
      10_000,
      "child never started",
    );
    writeRuntime(child.pid as number);
    const timeout = 400;
    const started = Date.now();

    const status = await make(systemProcessProbe, false, timeout).stop();

    expect(status.state).toBe("stopped");
    expect(await withTimeout(exited, 5000, "child never exited")).toBe("SIGKILL");
    expect(Date.now() - started).toBeGreaterThanOrEqual(timeout - 20);
    expect(runtimeStore.read()).toBeNull();
    expect(() => process.kill(child.pid as number, 0)).toThrow();
  }, 20_000);

  test("a polite player is stopped by quit alone, with no signals", async () => {
    let alive = true;
    const signals: string[] = [];
    const probe: ProcessProbe = {
      isPlayerAlive: async () => alive,
      signal: (_pid, signal) => {
        signals.push(signal);
      },
    };
    writeRuntime(777_777);
    const quitting = new PlayerController(paths, {
      runtimeStore,
      executable: fakeMpv,
      stopTimeoutMs: 1000,
      clientFactory: () => ({
        command: async (command) => {
          if (command[0] === "quit") {
            setTimeout(() => {
              alive = false;
            }, 40);
          }
          return null;
        },
      }),
      processProbe: probe,
    });

    const status = await quitting.stop();

    expect(status.state).toBe("stopped");
    expect(signals).toEqual([]);
  });

  test("ISC-23: stop reports stopped only once the player process is gone", async () => {
    let alive = true;
    const probe: ProcessProbe = {
      isPlayerAlive: async () => alive,
      signal: (_pid, signal) => {
        if (signal === "SIGTERM") {
          // The process takes a moment to die after the signal.
          setTimeout(() => {
            alive = false;
          }, 120);
        }
      },
    };
    writeRuntime(777_777);
    let resolvedAt = 0;
    let diedAt = 0;
    const originalProbe = probe.isPlayerAlive;
    probe.isPlayerAlive = async (...args) => {
      const value = await originalProbe(...args);
      if (!value && diedAt === 0) {
        diedAt = Date.now();
      }
      return value;
    };

    const result = make(probe, false, 1000).stop();
    void result.then(() => {
      resolvedAt = Date.now();
    });
    await sleep(60);

    // Part-way through, the process is still alive, so stop has not reported anything and
    // the runtime state that lets a later command find the player is still on disk.
    expect(resolvedAt).toBe(0);
    expect(runtimeStore.read()).not.toBeNull();
    expect((await result).state).toBe("stopped");
    expect(resolvedAt).toBeGreaterThanOrEqual(diedAt);
    expect(runtimeStore.read()).toBeNull();
  });

  test("ISC-23: a player that survives SIGKILL is reported as an error and its state is kept", async () => {
    const probe: ProcessProbe = { isPlayerAlive: async () => true, signal: () => undefined };
    writeRuntime(777_777);
    paths.ensureCacheDir();
    writeFileSync(paths.socket, "socket");

    await expect(make(probe, false, 60).stop()).rejects.toThrow(/did not stop/);

    expect(runtimeStore.read()?.pid).toBe(777_777);
    expect(existsSync(paths.socket)).toBe(true);
  });

  test("a process that is already gone when signalled counts as stopped", async () => {
    let alive = true;
    const probe: ProcessProbe = {
      isPlayerAlive: async () => alive,
      signal: () => {
        alive = false;
        const error = new Error("no such process") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      },
    };
    writeRuntime(777_777);

    expect((await make(probe, false, 100).stop()).state).toBe("stopped");
  });

  test("the real process probe does not mistake an unrelated live process for the player", async () => {
    // This test process is alive but its command line has no matching --input-ipc-server flag.
    const runtime: RuntimeState = {
      youtube_id: "abcdefghijk",
      station_name: "x",
      kind: "downloaded",
      pid: process.pid,
      socket_path: paths.socket,
      started_at: "2026-08-18T18:00:00Z",
      state: "playing",
    };

    expect(await systemProcessProbe.isPlayerAlive(runtime, paths.socket)).toBe(false);
    await waitUntil(() => true);
  });

  test("a fake mpv socket server answers the real client over a real unix socket", async () => {
    paths.ensureCacheDir();
    const server = await startFakeMpvSocket(paths.socket, (command) => (command[0] === "get_property" ? true : null));
    try {
      expect(await new MpvClient(paths.socket).command(["get_property", "pause"])).toBe(true);
    } finally {
      await closeServer(server);
    }
  });
});
