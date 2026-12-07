import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AppPaths } from "../src/paths.js";
import { StationStore } from "../src/storage.js";
import { TempRoots, nodeExecutable, waitUntil, withTimeout, writeExecutable } from "./helpers.js";

/**
 * These run the compiled CLI under Node, the way an installed `traumajunkee-radio` runs,
 * with a fake yt-dlp on PATH so nothing touches the network or the real library.
 */
const REPO = path.join(import.meta.dir, "..");
const CLI = path.join(REPO, "dist", "cli.js");
const FIXTURES = path.join(import.meta.dir, "fixtures");
const NODE = spawnSync("which", ["node"], { encoding: "utf8" }).stdout.trim();

const roots = new TempRoots();
const children: ChildProcess[] = [];

beforeAll(() => {
  const built = spawnSync("bun", ["run", "build"], { cwd: REPO, encoding: "utf8" });
  if (built.status !== 0) {
    throw new Error(`build failed:\n${built.stdout}\n${built.stderr}`);
  }
});

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
  }
});

afterAll(() => roots.cleanup());

interface Sandbox {
  root: string;
  dataDir: string;
  cacheDir: string;
  binDir: string;
  env: NodeJS.ProcessEnv;
}

function sandbox(options: { fixtureLibrary?: boolean } = {}): Sandbox {
  const root = roots.make();
  const dataDir = path.join(root, "data");
  const cacheDir = path.join(root, "cache");
  const binDir = path.join(root, "bin");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  // Node comes in through a symlink so PATH holds nothing else that could supply a real mpv or yt-dlp.
  symlinkSync(NODE, path.join(binDir, "node"));
  if (options.fixtureLibrary) {
    copyFileSync(path.join(FIXTURES, "library", "stations.json"), path.join(dataDir, "stations.json"));
  }
  return {
    root,
    dataDir,
    cacheDir,
    binDir,
    env: {
      PATH: `${binDir}:/usr/bin:/bin`,
      // The CLI appends Homebrew's folders to PATH; switch that off so no real mpv or yt-dlp is found.
      TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS: "",
      HOME: root,
      TRAUMAJUNKEE_RADIO_DATA_DIR: dataDir,
      TRAUMAJUNKEE_RADIO_CACHE_DIR: cacheDir,
      NO_COLOR: "1",
    },
  };
}

function runCli(box: Sandbox, args: string[]): { code: number | null; stdout: string; stderr: string } {
  const result = spawnSync(NODE, [CLI, ...args], { env: box.env, encoding: "utf8", input: "", timeout: 30_000 });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function spawnCli(box: Sandbox, args: string[]): { done: Promise<{ code: number | null; stdout: string; stderr: string }> } {
  const child = spawn(NODE, [CLI, ...args], { env: box.env, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  return {
    done: new Promise((resolve) => {
      child.once("close", (code) => resolve({ code, stdout, stderr }));
    }),
  };
}

/** A yt-dlp that answers inspect from the URL and, when downloading, can wait for a release file. */
function installFakeYtDlp(box: Sandbox, options: { holdUntil?: string; startedMarker?: string } = {}): void {
  writeExecutable(
    path.join(box.binDir, "yt-dlp"),
    nodeExecutable(`
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const target = args[args.length - 1];
const id = (target.match(/([A-Za-z0-9_-]{11})(?:[?&].*)?$/) || [])[1];
if (args.includes("--dump-single-json")) {
  console.log(JSON.stringify({ extractor_key: "Youtube", id, title: "Title of " + id, live_status: "not_live" }));
  process.exit(0);
}
const audioDir = args[args.indexOf("--paths") + 1];
fs.mkdirSync(audioDir, { recursive: true });
${options.startedMarker ? `fs.writeFileSync(${JSON.stringify(options.startedMarker)}, "started");` : ""}
${options.holdUntil ? `while (!fs.existsSync(${JSON.stringify(options.holdUntil)})) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }` : ""}
const file = path.join(audioDir, id + ".webm");
fs.writeFileSync(file, "audio");
console.log(file);
`),
  );
}

describe("the built CLI under Node", () => {
  test("ISC-3: --version prints the package version", () => {
    const box = sandbox();
    const { code, stdout } = runCli(box, ["--version"]);

    expect(code).toBe(0);
    expect(stdout).toBe("traumajunkee-radio 0.3.1\n");
  });

  test("the entry file is executable and starts with a node shebang", () => {
    expect(readFileSync(CLI, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
    expect(statSync(CLI).mode & 0o111).not.toBe(0);
  });

  test("the compiled version matches package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8")) as { version: string };
    expect(runCli(sandbox(), ["--version"]).stdout).toBe(`traumajunkee-radio ${pkg.version}\n`);
  });

  test("no arguments without a terminal is a usage error, never a hang", () => {
    const box = sandbox();
    const { code, stdout, stderr } = runCli(box, []);

    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toBe("Error: No command supplied. Use list, play QUERY, or --agent-help\n");
  });

  test("list --json against the 0.2.0 fixture library matches the golden file", () => {
    const box = sandbox({ fixtureLibrary: true });
    const { code, stdout } = runCli(box, ["list", "--json"]);

    expect(code).toBe(0);
    expect(stdout).toBe(readFileSync(path.join(FIXTURES, "golden", "list-json.out"), "utf8"));
  });

  test("a missing mpv names the formula and exits 5", () => {
    const box = sandbox({ fixtureLibrary: true });
    // The fixture station already has audio, so play reaches mpv, which is not on this PATH.
    mkdirSync(path.join(box.dataDir, "audio"), { recursive: true });
    writeFileSync(path.join(box.dataDir, "audio", "abcdefghijk.webm"), "audio");
    const { code, stderr } = runCli(box, ["play", "--exact", "Morrowind Lo-Fi"]);

    expect(code).toBe(5);
    expect(stderr).toContain("brew install mpv");
  });
});

describe("real processes sharing one library", () => {
  test("ISC-14 end to end: concurrent `add` commands all land in stations.json", async () => {
    const box = sandbox();
    installFakeYtDlp(box);
    const ids = ["aaaaaaaaaa1", "bbbbbbbbbb2", "cccccccccc3", "dddddddddd4", "eeeeeeeeee5", "ffffffffff6"];

    const runs = ids.map((id, position) =>
      spawnCli(box, ["add", `https://youtu.be/${id}`, "--name", `Station ${position}`]),
    );
    const results = await withTimeout(Promise.all(runs.map((run) => run.done)), 60_000, "adds did not finish");

    expect(results.map((result) => result.code)).toEqual(ids.map(() => 0));
    const stations = new StationStore(new AppPaths(box.dataDir, box.cacheDir)).list();
    expect(stations.map((station) => station.name).sort()).toEqual(ids.map((_id, position) => `Station ${position}`));
    expect(existsSync(path.join(box.cacheDir, "registry.lock"))).toBe(false);
  }, 70_000);

  test("ISC-16 end to end: a rename finishes while another process is still downloading", async () => {
    const box = sandbox({ fixtureLibrary: true });
    const release = path.join(box.root, "release");
    const started = path.join(box.root, "started");
    installFakeYtDlp(box, { holdUntil: release, startedMarker: started });

    const slowAdd = spawnCli(box, ["add", "https://youtu.be/slowvideo01", "--name", "Slow One"]);
    await waitUntil(() => existsSync(started), 20_000, "the fake download to start");

    const began = Date.now();
    const renamed = runCli(box, ["rename", "--exact", "Claude FM", "--name", "Claude Radio"]);
    const took = Date.now() - began;

    expect(renamed.code).toBe(0);
    expect(renamed.stdout).toBe("Renamed: Claude Radio\n");
    expect(took).toBeLessThan(10_000);
    expect(existsSync(release)).toBe(false);

    writeFileSync(release, "go");
    const added = await withTimeout(slowAdd.done, 30_000, "slow add did not finish");
    expect(added.code).toBe(0);
    expect(added.stdout).toBe("Saved: Slow One\n");
    const names = new StationStore(new AppPaths(box.dataDir, box.cacheDir)).list().map((station) => station.name);
    expect(names).toContain("Claude Radio");
    expect(names).toContain("Slow One");
  }, 70_000);

  test("two processes adding the same video: one saves it, the other reports the duplicate (exit 6)", async () => {
    const box = sandbox();
    installFakeYtDlp(box);

    const first = spawnCli(box, ["add", "https://youtu.be/samevideo01", "--name", "First Name"]);
    const second = spawnCli(box, ["add", "https://youtu.be/samevideo01", "--name", "Second Name"]);
    const results = await withTimeout(Promise.all([first.done, second.done]), 60_000, "adds did not finish");

    expect(results.map((result) => result.code).sort()).toEqual([0, 6]);
    const stations = new StationStore(new AppPaths(box.dataDir, box.cacheDir)).list();
    expect(stations).toHaveLength(1);
    expect(existsSync(path.join(box.dataDir, "audio", "samevideo01.webm"))).toBe(true);
  }, 70_000);
});
