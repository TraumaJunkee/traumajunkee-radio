import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { DependencyError, UnsupportedSourceError, YouTubeError } from "../src/errors.js";
import { AppPaths } from "../src/paths.js";
import { YouTubeClient, type SourceInfo } from "../src/youtube.js";
import { TempRoots, nodeExecutable, writeExecutable } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

const SOURCE: SourceInfo = {
  youtubeId: "abcdefghijk",
  canonicalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
  title: "Original title",
  liveStatus: "not_live",
};

describe("YouTubeClientTests", () => {
  let root: string;
  let paths: AppPaths;
  let metadata: Record<string, unknown>;
  let metadataPath: string;
  let invocationsPath: string;
  let client: YouTubeClient;

  const writeMetadata = (): void => writeFileSync(metadataPath, JSON.stringify(metadata), "utf8");

  const fakeYtDlp = (name: string, exitCode = 0, stderr = ""): string =>
    writeExecutable(
      path.join(root, name),
      nodeExecutable(`
const fs = require("node:fs");
const path = require("node:path");
fs.appendFileSync(${JSON.stringify(invocationsPath)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (${exitCode}) {
  process.stderr.write(${JSON.stringify(stderr)} + "\\n");
  process.exit(${exitCode});
}
const metadata = JSON.parse(fs.readFileSync(${JSON.stringify(metadataPath)}, "utf8"));
if (process.argv.includes("--dump-single-json")) {
  console.log(JSON.stringify(metadata));
  process.exit(0);
}
const audioDir = process.argv[process.argv.indexOf("--paths") + 1];
fs.mkdirSync(audioDir, { recursive: true });
const completed = path.join(audioDir, metadata.id + "." + (metadata.ext || "webm"));
fs.writeFileSync(completed, "audio");
console.log(completed);
`),
    );

  const invocations = (): string[][] =>
    existsSync(invocationsPath)
      ? readFileSync(invocationsPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as string[])
      : [];

  beforeEach(() => {
    root = roots.make();
    paths = AppPaths.forTest(root);
    paths.ensureDataDirs();
    metadataPath = path.join(root, "metadata.json");
    invocationsPath = path.join(root, "invocations.jsonl");
    metadata = {
      id: "abcdefghijk",
      extractor_key: "Youtube",
      title: "Original title",
      live_status: "not_live",
      ext: "webm",
    };
    writeMetadata();
    client = new YouTubeClient(fakeYtDlp("yt-dlp"));
  });

  test("inspect canonicalizes short url with tracking", async () => {
    const submitted = "https://youtu.be/abcdefghijk?si=tracking";

    const source = await client.inspect(submitted);

    expect(source).toEqual(SOURCE);
    const invocation = invocations()[0] as string[];
    expect(invocation).toContain("--no-playlist");
    expect(invocation.slice(-2)).toEqual(["--", submitted]);
  });

  test("inspect preserves supported live states", async () => {
    for (const status of ["is_live", "is_upcoming", "post_live", "was_live", "not_live"]) {
      metadata["live_status"] = status;
      writeMetadata();
      expect((await client.inspect("https://youtu.be/abcdefghijk")).liveStatus).toBe(status);
    }
  });

  test("inspect rejects non youtube extractor", async () => {
    metadata["extractor_key"] = "Generic";
    writeMetadata();

    await expect(client.inspect("https://example.com/video")).rejects.toThrow(/single YouTube/);
  });

  test("inspect rejects invalid id and unknown live status", async () => {
    for (const [field, value] of [
      ["id", "too-short"],
      ["live_status", "mystery"],
    ] as const) {
      metadata = {
        id: "abcdefghijk",
        extractor_key: "Youtube",
        title: "Original title",
        live_status: "not_live",
        [field]: value,
      };
      writeMetadata();
      await expect(client.inspect("https://youtu.be/abcdefghijk")).rejects.toBeInstanceOf(UnsupportedSourceError);
    }
  });

  test("failed yt-dlp surfaces concise stderr", async () => {
    const failing = new YouTubeClient(fakeYtDlp("failing-yt-dlp", 2, "Video unavailable"));

    await expect(failing.inspect("https://youtu.be/abcdefghijk")).rejects.toThrow(/Video unavailable/);
    await expect(failing.inspect("https://youtu.be/abcdefghijk")).rejects.toBeInstanceOf(YouTubeError);
  });

  test("missing executable names homebrew formula", async () => {
    const missing = new YouTubeClient(path.join(root, "missing"));

    await expect(missing.inspect("https://youtu.be/abcdefghijk")).rejects.toThrow(/brew install yt-dlp/);
    await expect(missing.inspect("https://youtu.be/abcdefghijk")).rejects.toBeInstanceOf(DependencyError);
  });

  test("download keeps original extension without transcoding", async () => {
    const source = await client.inspect("https://youtu.be/abcdefghijk");

    const filename = await client.download(source, paths.audioDir);

    expect(filename).toBe("abcdefghijk.webm");
    expect(readFileSync(path.join(paths.audioDir, filename), "utf8")).toBe("audio");
    const invocation = invocations().at(-1) as string[];
    expect(invocation).toContain("bestaudio");
    expect(invocation).not.toContain("--extract-audio");
    expect(invocation).not.toContain("--audio-format");
    expect(invocation.slice(-2)).toEqual(["--", source.canonicalUrl]);
  });

  test("download retries 403 with token free embedded client", async () => {
    const retrying = new YouTubeClient(
      writeExecutable(
        path.join(root, "retry-yt-dlp"),
        nodeExecutable(`
const fs = require("node:fs");
const path = require("node:path");
fs.appendFileSync(${JSON.stringify(invocationsPath)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (!process.argv.includes("youtube:player_client=web_embedded")) {
  process.stderr.write("ERROR: unable to download video data: HTTP Error 403: Forbidden\\n");
  process.exit(1);
}
const audioDir = process.argv[process.argv.indexOf("--paths") + 1];
const completed = path.join(audioDir, "abcdefghijk.m4a");
fs.writeFileSync(completed, "audio");
console.log(completed);
`),
      ),
    );

    const filename = await retrying.download(SOURCE, paths.audioDir);

    expect(filename).toBe("abcdefghijk.m4a");
    const calls = invocations();
    expect(calls).toHaveLength(2);
    expect(calls[0]).not.toContain("--extractor-args");
    expect(calls[1]).toContain("--js-runtimes");
    expect(calls[1]).toContain("node");
    expect(calls[1]).toContain("youtube:player_client=web_embedded");
  });

  test("download does not retry non 403 failures", async () => {
    const failing = new YouTubeClient(fakeYtDlp("failing-yt-dlp", 1, "Video unavailable"));

    await expect(failing.download(SOURCE, paths.audioDir)).rejects.toThrow(/Video unavailable/);

    expect(invocations()).toHaveLength(1);
  });

  test("download rejects reported path outside audio directory", async () => {
    const outside = path.join(root, "outside.webm");
    const bad = new YouTubeClient(
      writeExecutable(
        path.join(root, "bad-yt-dlp"),
        nodeExecutable(`
require("node:fs").writeFileSync(${JSON.stringify(outside)}, "audio");
console.log(${JSON.stringify(outside)});
`),
      ),
    );

    await expect(bad.download(SOURCE, paths.audioDir)).rejects.toThrow(/outside managed audio/);
  });

  test("download rejects a reported file that belongs to a different video", async () => {
    const mismatched = new YouTubeClient(
      writeExecutable(
        path.join(root, "mismatch-yt-dlp"),
        nodeExecutable(`
const path = require("node:path");
const audioDir = process.argv[process.argv.indexOf("--paths") + 1];
const file = path.join(audioDir, "zzzzzzzzzzz.webm");
require("node:fs").writeFileSync(file, "audio");
console.log(file);
`),
      ),
    );

    await expect(mismatched.download(SOURCE, paths.audioDir)).rejects.toThrow(/unexpected audio filename/);
  });

  test("arguments are passed as an array, so a hostile URL cannot inject a shell command", async () => {
    const marker = path.join(root, "pwned");
    const hostile = `https://youtu.be/abcdefghijk; touch ${marker}`;

    await client.inspect(hostile);

    expect(existsSync(marker)).toBe(false);
    expect((invocations()[0] as string[]).at(-1)).toBe(hostile);
  });
});
