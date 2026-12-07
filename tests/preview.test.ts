import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { PANE_STILL_MARKER } from "../src/fzf-control.js";
import { StringInput, TextCollector } from "../src/io.js";
import { main } from "../src/main.js";
import { Station, type RuntimeState } from "../src/models.js";
import {
  ACTION_DESCRIPTIONS,
  formatLastPlayed,
  formatSize,
  paneScrolls,
  renderPreview,
  runPreviewCommand,
} from "../src/preview.js";
import { AppPaths } from "../src/paths.js";
import { RuntimeStore, StationStore } from "../src/storage.js";
import { TempRoots, downloadedStation, liveStation } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

const NOW = Date.UTC(2026, 11, 7, 18, 30, 0);

const downloaded = (title: string, lastPlayedAt: string | null = "2026-12-06T22:15:00Z"): Station => {
  const base = Station.downloaded({
    youtubeId: "abcdefghijk",
    name: "Morrowind Lo-Fi",
    canonicalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
    audioFilename: "abcdefghijk.webm",
    sourceTitle: title,
    now: "2026-08-18T18:00:00Z",
  });
  return lastPlayedAt === null ? base : base.withLastPlayed(lastPlayedAt);
};

const pane = (
  station: Station,
  extra: Partial<Parameters<typeof renderPreview>[0]> = {},
): string =>
  renderPreview({
    stations: [station],
    runtime: null,
    key: station.youtubeId,
    columns: null,
    nowMs: NOW,
    audioSize: () => 1_234_567,
    timeZone: "UTC",
    ...extra,
  });

describe("ISC-25: the pane for a station", () => {
  test("shows the source title, kind, last played time and a youtu.be link", () => {
    const text = pane(downloaded("Morrowind Ambient Music for Deep Focus"));

    expect(text.split("\n")[0]).toBe("Morrowind Ambient Music for Deep Focus");
    expect(text).toContain("Kind: downloaded");
    expect(text).toContain("Last played: yesterday 22:15");
    expect(text).toContain("Link: youtu.be/abcdefghijk");
    expect(text.endsWith("\n")).toBe(true);
  });

  test("a live station says it is live and carries its live state", () => {
    const text = pane(liveStation("Jazz Cafe", "bbbbbbbbbbb"), { key: "bbbbbbbbbbb", stations: [liveStation("Jazz Cafe", "bbbbbbbbbbb")] });

    expect(text).toContain("Kind: live stream (is_live)");
    expect(text).toContain("Link: youtu.be/bbbbbbbbbbb");
  });

  test("a station that has never played says so", () => {
    expect(pane(downloaded("T", null))).toContain("Last played: never");
  });

  test("the station name stands in when the source title is empty", () => {
    expect(pane(downloaded("")).split("\n")[0]).toBe("Morrowind Lo-Fi");
  });

  test("the playing station shows its state, the others do not", () => {
    const station = downloaded("T");
    const runtime = (state: RuntimeState["state"]): RuntimeState => ({
      youtube_id: "abcdefghijk",
      station_name: "Morrowind Lo-Fi",
      kind: "downloaded",
      pid: 1,
      socket_path: "/x",
      started_at: "2026-12-07T18:00:00Z",
      state,
    });

    expect(pane(station, { runtime: runtime("playing") })).toContain("Status: playing");
    expect(pane(station, { runtime: runtime("paused") })).toContain("Status: paused");
    expect(pane(station, { runtime: runtime("starting") })).toContain("Status: starting");
    expect(pane(station)).not.toContain("Status:");
    expect(pane(station, { runtime: { ...runtime("playing"), youtube_id: "zzzzzzzzzzz" } })).not.toContain("Status:");
  });

  test("a hostile source title cannot put control characters in the pane", () => {
    const text = pane(downloaded("Radio\u001b[2J\nsecond line"));
    expect(text).not.toContain("\u001b");
    expect(text.split("\n")[0]).toBe("Radio [2J second line");
  });

  test("a key that is no longer in the registry says so", () => {
    expect(renderPreview({ stations: [], runtime: null, key: "abcdefghijk", columns: null, nowMs: NOW, audioSize: () => null })).toBe(
      "This station is no longer saved.\n",
    );
  });
});

describe("ISC-37: a downloaded station also shows its audio file size", () => {
  test("the size is printed in decimal units", () => {
    expect(pane(downloaded("T"))).toContain("Size: 1.2 MB");
    expect(pane(downloaded("T"), { audioSize: () => 5_000 })).toContain("Size: 5.0 kB");
    expect(pane(downloaded("T"), { audioSize: () => 999 })).toContain("Size: 999 B");
    expect(pane(downloaded("T"), { audioSize: () => 3_400_000_000 })).toContain("Size: 3.4 GB");
  });

  test("a live station has no size line and a missing file is named", () => {
    const live = liveStation("Jazz Cafe", "bbbbbbbbbbb");
    expect(pane(live, { key: "bbbbbbbbbbb", stations: [live] })).not.toContain("Size:");
    expect(pane(downloaded("T"), { audioSize: () => null })).toContain("Size: audio file missing");
  });

  test("formatSize rounds to one decimal", () => {
    expect(formatSize(0)).toBe("0 B");
    expect(formatSize(1000)).toBe("1.0 kB");
    expect(formatSize(1_234_567)).toBe("1.2 MB");
    expect(formatSize(999_999)).toBe("1000.0 kB");
  });
});

describe("ISC-26: a row that is not a station gets a one-line description", () => {
  test("every action in the main menu has exactly one line", () => {
    for (const key of ["playback", "add", "rename", "delete", "quit"]) {
      const text = renderPreview({ stations: [], runtime: null, key, columns: 30, nowMs: NOW, audioSize: () => null });

      expect(text).toBe(`${ACTION_DESCRIPTIONS[key]}\n`);
      expect(text.trimEnd()).not.toContain("\n");
      expect(text.trim().length).toBeGreaterThan(10);
    }
  });

  test("the descriptions say what the row does", () => {
    expect(ACTION_DESCRIPTIONS["quit"]).toContain("keeps playing");
    expect(ACTION_DESCRIPTIONS["delete"]).toContain("audio");
  });

  test("an unknown key draws an empty pane", () => {
    expect(renderPreview({ stations: [], runtime: null, key: "nonsense", columns: null, nowMs: NOW, audioSize: () => null })).toBe("");
    expect(renderPreview({ stations: [], runtime: null, key: "", columns: null, nowMs: NOW, audioSize: () => null })).toBe("");
  });

  test("a station is never confused with an action, or an action with a station", () => {
    // Station keys are 11 characters, action keys are shorter words, so the two cannot collide.
    for (const key of Object.keys(ACTION_DESCRIPTIONS)) {
      expect(key.length).not.toBe(11);
    }
  });
});

describe("last played", () => {
  const at = (iso: string): string => formatLastPlayed(iso, new Date(NOW), "UTC");

  test("today, yesterday, this year and earlier years", () => {
    expect(at("2026-12-07T09:05:00Z")).toBe("today 09:05");
    expect(at("2026-12-06T21:40:00Z")).toBe("yesterday 21:40");
    expect(at("2026-12-03T09:12:00Z")).toBe("Dec 3 09:12");
    expect(at("2025-12-03T09:12:00Z")).toBe("Dec 3 2025 09:12");
  });

  test("it is written in the local time zone", () => {
    expect(formatLastPlayed("2026-12-07T01:30:00Z", new Date(NOW), "America/Chicago")).toBe("yesterday 19:30");
  });

  test("a missing or unreadable stamp has a plain answer", () => {
    expect(formatLastPlayed(null, new Date(NOW), "UTC")).toBe("never");
    expect(formatLastPlayed("garbage", new Date(NOW), "UTC")).toBe("unknown");
  });

  test("a stamp in the future (clock skew) is still just a date", () => {
    expect(at("2026-12-09T10:00:00Z")).toBe("Dec 9 10:00");
  });
});

async function saveWithTitle(paths: AppPaths, title: string): Promise<void> {
  paths.ensureDataDirs();
  const store = new StationStore(paths);
  await store.add(downloadedStation("Morrowind Lo-Fi", "abcdefghijk"));
  await store.replace(
    (store.list()[0] as Station).withLiveSource({ liveStatus: "not_live", sourceTitle: title, now: "2026-12-07T18:00:00Z" }),
  );
}

describe("the hidden __preview command", () => {
  const setup = () => {
    const root = roots.make();
    const paths = AppPaths.forTest(root);
    return { root, paths, environ: { TRAUMAJUNKEE_RADIO_DATA_DIR: paths.dataDir, TRAUMAJUNKEE_RADIO_CACHE_DIR: paths.cacheDir } };
  };

  const run = async (argv: string[], environ: Record<string, string>) => {
    const stdout = new TextCollector();
    const stderr = new TextCollector();
    const code = await main(argv, {
      environ,
      stdin: new StringInput(""),
      stdout,
      stderr,
      serviceFactory: () => {
        throw new Error("the preview must not start the service");
      },
    });
    return { code, stdout: stdout.text, stderr: stderr.text };
  };

  test("prints the pane for a saved station, read from the registry and the audio file", async () => {
    const { paths, environ } = setup();
    paths.ensureDataDirs();
    const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk", { lastPlayedAt: "2026-12-06T22:15:00Z" });
    await new StationStore(paths).add(station);
    writeFileSync(path.join(paths.audioDir, "abcdefghijk.webm"), Buffer.alloc(2_500_000));

    const { code, stdout, stderr } = await run(["__preview", "abcdefghijk"], environ);

    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("Morrowind Lo-Fi");
    expect(stdout).toContain("Link: youtu.be/abcdefghijk");
    expect(stdout).toContain("Size: 2.5 MB");
  });

  test("shows the playing state from the runtime file without asking the player", async () => {
    const { paths, environ } = setup();
    paths.ensureDataDirs();
    const station = downloadedStation("Morrowind Lo-Fi", "abcdefghijk");
    await new StationStore(paths).add(station);
    new RuntimeStore(paths).write({
      youtube_id: "abcdefghijk",
      station_name: "Morrowind Lo-Fi",
      kind: "downloaded",
      pid: 4242,
      socket_path: paths.socket,
      started_at: "2026-12-07T18:00:00Z",
      state: "paused",
    });

    expect((await run(["__preview", "abcdefghijk"], environ)).stdout).toContain("Status: paused");
  });

  test("an action key prints its description", async () => {
    const { environ } = setup();
    expect((await run(["__preview", "quit"], environ)).stdout).toBe(`${ACTION_DESCRIPTIONS["quit"]}\n`);
  });

  test("it creates no directory and no file, even where nothing exists yet", async () => {
    const root = roots.make();
    const data = path.join(root, "never", "made", "data");
    const cache = path.join(root, "never", "made", "cache");

    for (const key of ["abcdefghijk", "quit", "playback", "garbage"]) {
      const { code } = await run(["__preview", key], { TRAUMAJUNKEE_RADIO_DATA_DIR: data, TRAUMAJUNKEE_RADIO_CACHE_DIR: cache });
      expect(code).toBe(0);
    }
    expect(existsSync(path.join(root, "never"))).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  test("it does not even read the registry for an action row", async () => {
    const { paths, environ } = setup();
    mkdirSync(paths.dataDir, { recursive: true });
    writeFileSync(paths.registry, "this is not json");

    expect((await run(["__preview", "add"], environ)).stdout).toBe(`${ACTION_DESCRIPTIONS["add"]}\n`);
  });

  test("a broken registry is reported inside the pane, with exit status 0", async () => {
    const { paths, environ } = setup();
    mkdirSync(paths.dataDir, { recursive: true });
    writeFileSync(paths.registry, "this is not json");

    const { code, stdout } = await run(["__preview", "abcdefghijk"], environ);
    expect(code).toBe(0);
    expect(stdout).toStartWith("Preview unavailable: ");
  });

  test("with fzf's control socket up and a long title it scrolls to the pane width", async () => {
    const { paths, environ } = setup();
    const title = "A very long source title that cannot possibly fit in a thirty column pane";
    await saveWithTitle(paths, title);
    const socketDir = path.join(roots.make(), "sock");
    mkdirSync(socketDir);
    const env = { ...environ, FZF_SOCK: path.join(socketDir, "fzf.sock"), FZF_PREVIEW_COLUMNS: "30" };
    const frame = (nowMs: number): string => {
      const out = new TextCollector();
      runPreviewCommand(["abcdefghijk"], env, out, nowMs);
      return out.text;
    };

    const first = frame(0);
    const second = frame(250);

    expect(first.split("\n")[0]).toBe(title.slice(0, 30));
    expect(second.split("\n")[0]).toBe(title.slice(1, 31));
    expect(first.split("\n").slice(1)).toEqual(second.split("\n").slice(1));
    // A scrolling pane needs redrawing, so it takes the still marker away.
    expect(existsSync(path.join(socketDir, PANE_STILL_MARKER))).toBe(false);
  });

  test("a title that fits, or an action row, leaves the still marker so the menu stops redrawing", async () => {
    const { paths, environ } = setup();
    paths.ensureDataDirs();
    await new StationStore(paths).add(downloadedStation("Short", "abcdefghijk"));
    const socketDir = path.join(roots.make(), "sock");
    mkdirSync(socketDir);
    const env = { ...environ, FZF_SOCK: path.join(socketDir, "fzf.sock"), FZF_PREVIEW_COLUMNS: "30" };

    runPreviewCommand(["abcdefghijk"], env, new TextCollector(), 0);
    expect(existsSync(path.join(socketDir, PANE_STILL_MARKER))).toBe(true);

    runPreviewCommand(["quit"], env, new TextCollector(), 0);
    expect(existsSync(path.join(socketDir, PANE_STILL_MARKER))).toBe(true);
  });

  test("without fzf's control socket the title is shown whole, because nothing would move it", async () => {
    const { paths, environ } = setup();
    const title = "A very long source title that cannot possibly fit in a thirty column pane";
    await saveWithTitle(paths, title);

    const out = new TextCollector();
    runPreviewCommand(["abcdefghijk"], { ...environ, FZF_PREVIEW_COLUMNS: "30" }, out, 0);

    expect(out.text.split("\n")[0]).toBe(title);
  });

  test("paneScrolls is true only for a station whose title is wider than the pane", () => {
    const long = downloaded("x".repeat(40));
    const short = downloaded("short");
    expect(paneScrolls({ stations: [long], key: "abcdefghijk", columns: 30 })).toBe(true);
    expect(paneScrolls({ stations: [long], key: "abcdefghijk", columns: 40 })).toBe(false);
    expect(paneScrolls({ stations: [short], key: "abcdefghijk", columns: 30 })).toBe(false);
    expect(paneScrolls({ stations: [long], key: "abcdefghijk", columns: null })).toBe(false);
    expect(paneScrolls({ stations: [long], key: "quit", columns: 30 })).toBe(false);
  });
});
