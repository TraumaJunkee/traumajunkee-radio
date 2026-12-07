import { afterEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { StorageError } from "../src/errors.js";
import { withFileLock } from "../src/lock.js";
import { StationStore } from "../src/storage.js";
import { TempRoots, sleep, waitUntil, withTimeout } from "./helpers.js";

const roots = new TempRoots();
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
  }
  roots.cleanup();
});

const SRC = path.join(import.meta.dir, "..", "src");

/** Runs a TypeScript snippet in a separate OS process. */
function runChild(script: string, args: string[]): { done: Promise<number>; child: ChildProcess; stderr: () => string } {
  const root = roots.make();
  const file = path.join(root, "child.ts");
  writeFileSync(file, script, "utf8");
  const child = spawn(process.execPath, [file, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdout?.resume();
  const done = new Promise<number>((resolve) => {
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 128 : 1)));
  });
  return { done, child, stderr: () => stderr };
}

const ADD_SCRIPT = `
import { existsSync } from "node:fs";
import { AppPaths } from ${JSON.stringify(path.join(SRC, "paths.ts"))};
import { Station } from ${JSON.stringify(path.join(SRC, "models.ts"))};
import { StationStore } from ${JSON.stringify(path.join(SRC, "storage.ts"))};

const [root, barrier, prefix, count] = process.argv.slice(2);
const paths = AppPaths.forTest(root);
const store = new StationStore(paths);
while (!existsSync(barrier)) {
  await new Promise((resolve) => setTimeout(resolve, 1));
}
for (let index = 0; index < Number(count); index += 1) {
  const id = (prefix + String(index).padStart(2, "0") + "xxxxxxxxxxx").slice(0, 11);
  await store.add(Station.downloaded({
    youtubeId: id,
    name: "Station " + prefix + index,
    canonicalUrl: "https://www.youtube.com/watch?v=" + id,
    audioFilename: id + ".webm",
    sourceTitle: "t",
    now: "2026-08-18T18:00:00Z",
  }));
}
`;

const COUNTER_SCRIPT = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { withFileLock } from ${JSON.stringify(path.join(SRC, "lock.ts"))};

const [lockPath, counterPath, barrier, rounds] = process.argv.slice(2);
while (!existsSync(barrier)) {
  await new Promise((resolve) => setTimeout(resolve, 1));
}
for (let round = 0; round < Number(rounds); round += 1) {
  await withFileLock(lockPath, async () => {
    // A deliberately racy read, pause, write. Only mutual exclusion keeps the total right.
    const value = Number(readFileSync(counterPath, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 3));
    writeFileSync(counterPath, String(value + 1));
  });
}
`;

const HOLD_SCRIPT = `
import { writeFileSync } from "node:fs";
import { withFileLock } from ${JSON.stringify(path.join(SRC, "lock.ts"))};

const [lockPath, readyPath] = process.argv.slice(2);
await withFileLock(lockPath, async () => {
  writeFileSync(readyPath, "held");
  await new Promise(() => undefined);
});
`;

describe("cross-process lock", () => {
  test("ISC-14: processes adding different stations at the same moment all land in stations.json", async () => {
    const root = roots.make();
    const barrier = path.join(root, "go");
    const prefixes = ["a", "b", "c", "d", "e", "f"];
    const perProcess = 4;
    const runs = prefixes.map((prefix) => runChild(ADD_SCRIPT, [root, barrier, prefix, String(perProcess)]));
    await sleep(400);
    writeFileSync(barrier, "go");

    const codes = await withTimeout(Promise.all(runs.map((run) => run.done)), 30_000, "adders did not finish");

    expect(codes).toEqual(prefixes.map(() => 0));
    expect(runs.map((run) => run.stderr()).join("")).toBe("");
    const { AppPaths } = await import("../src/paths.js");
    const stations = new StationStore(AppPaths.forTest(root)).list();
    expect(stations).toHaveLength(prefixes.length * perProcess);
    expect(new Set(stations.map((item) => item.youtubeId)).size).toBe(prefixes.length * perProcess);
  }, 40_000);

  test("the lock gives real mutual exclusion across processes", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "x.lock");
    const counterPath = path.join(root, "counter");
    const barrier = path.join(root, "go");
    writeFileSync(counterPath, "0");
    const runs = Array.from({ length: 5 }, () => runChild(COUNTER_SCRIPT, [lockPath, counterPath, barrier, "6"]));
    await sleep(400);
    writeFileSync(barrier, "go");

    const codes = await withTimeout(Promise.all(runs.map((run) => run.done)), 30_000, "counters did not finish");

    expect(codes).toEqual([0, 0, 0, 0, 0]);
    expect(readFileSync(counterPath, "utf8")).toBe("30");
    expect(existsSync(lockPath)).toBe(false);
  }, 40_000);

  test("ISC-22: a lock left by a killed process blocks the next command for at most 10 seconds", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    const readyPath = path.join(root, "ready");
    const holder = runChild(HOLD_SCRIPT, [lockPath, readyPath]);
    await waitUntil(() => existsSync(readyPath), 10_000, "holder to take the lock");
    expect(existsSync(lockPath)).toBe(true);
    holder.child.kill("SIGKILL");
    await holder.done;
    expect(existsSync(lockPath)).toBe(true);

    const started = Date.now();
    await withFileLock(lockPath, () => undefined, { timeoutMs: 10_000 });
    const waited = Date.now() - started;

    expect(waited).toBeLessThan(10_000);
    expect(existsSync(lockPath)).toBe(false);
  }, 20_000);

  test("a lock held by a live process is not stolen", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    const readyPath = path.join(root, "ready");
    runChild(HOLD_SCRIPT, [lockPath, readyPath]);
    await waitUntil(() => existsSync(readyPath), 10_000, "holder to take the lock");

    await expect(withFileLock(lockPath, () => undefined, { timeoutMs: 400 })).rejects.toBeInstanceOf(StorageError);
    expect(existsSync(lockPath)).toBe(true);
  }, 20_000);

  test("a lock older than the stale age is reclaimed even when its pid looks alive", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    writeFileSync(lockPath, `${process.pid}:oldtoken\n`);
    const { utimesSync } = await import("node:fs");
    const longAgo = new Date(Date.now() - 600_000);
    utimesSync(lockPath, longAgo, longAgo);

    const started = Date.now();
    await withFileLock(lockPath, () => undefined, { timeoutMs: 5000, staleAfterMs: 60_000 });

    expect(Date.now() - started).toBeLessThan(5000);
  });

  test("a lock file with garbage content is reclaimed once it is old enough to be abandoned", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    writeFileSync(lockPath, "not a lock");
    const { utimesSync } = await import("node:fs");
    const longAgo = new Date(Date.now() - 10_000);
    utimesSync(lockPath, longAgo, longAgo);

    await withFileLock(lockPath, () => undefined, { timeoutMs: 5000 });

    expect(existsSync(lockPath)).toBe(false);
  });

  test("an injected liveness check decides whether the owner is gone", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    writeFileSync(lockPath, `999999:token\n`);

    await withFileLock(lockPath, () => undefined, { timeoutMs: 2000, isProcessAlive: () => false });
    writeFileSync(lockPath, `999999:token\n`);

    await expect(
      withFileLock(lockPath, () => undefined, { timeoutMs: 300, isProcessAlive: () => true }),
    ).rejects.toBeInstanceOf(StorageError);
  });
});

describe("in-process behavior", () => {
  test("nested calls reuse the lock instead of waiting on themselves", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    const order: string[] = [];

    await withTimeout(
      withFileLock(lockPath, async () => {
        order.push("outer");
        await withFileLock(lockPath, async () => {
          order.push("inner");
        });
      }),
      2000,
      "nested lock deadlocked",
    );

    expect(order).toEqual(["outer", "inner"]);
    expect(existsSync(lockPath)).toBe(false);
  });

  test("concurrent callers in one process run one at a time", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");
    let running = 0;
    let peak = 0;
    const task = () =>
      withFileLock(lockPath, async () => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(15);
        running -= 1;
      });

    await Promise.all([task(), task(), task(), task()]);

    expect(peak).toBe(1);
  });

  test("the lock is released when the work throws", async () => {
    const root = roots.make();
    const lockPath = path.join(root, "registry.lock");

    await expect(
      withFileLock(lockPath, () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(existsSync(lockPath)).toBe(false);
    await withFileLock(lockPath, () => undefined, { timeoutMs: 500 });
  });
});
