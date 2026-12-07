import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ConflictError, StorageError, UnsafePathError, ValidationError } from "../src/errors.js";
import { Station, type RuntimeState } from "../src/models.js";
import type { AppPaths } from "../src/paths.js";
import { RadioService } from "../src/app.js";
import { RuntimeStore, StationStore, operationLock } from "../src/storage.js";
import { FakePlayer, FakeYouTubeClient, TempRoots, downloadedStation, withTimeout } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

const FIXTURE_REGISTRY = path.join(import.meta.dir, "fixtures", "library", "stations.json");

function station(youtubeId = "abcdefghijk", name = "TES Morrowind Lo-Fi"): Station {
  return Station.downloaded({
    youtubeId,
    name,
    canonicalUrl: `https://www.youtube.com/watch?v=${youtubeId}`,
    audioFilename: `${youtubeId}.webm`,
    sourceTitle: "Original title",
    now: "2026-08-18T18:00:00Z",
  });
}

describe("StorageTests", () => {
  let paths: AppPaths;
  let store: StationStore;

  beforeEach(() => {
    paths = roots.paths();
    store = new StationStore(paths);
  });

  const writeLegacy = (): void => {
    paths.ensureDataDirs();
    const legacy = station().toRecord() as unknown as Record<string, unknown>;
    delete legacy["last_played_at"];
    writeFileSync(paths.registry, JSON.stringify({ schema_version: 1, stations: [legacy] }), "utf8");
  };

  test("missing registry lists no stations without creating directories", () => {
    expect(store.list()).toEqual([]);
    expect(existsSync(paths.dataDir)).toBe(false);
  });

  test("registry round trip uses versioned schema", async () => {
    const saved = station();
    await store.add(saved);

    expect(store.list()).toEqual([saved]);
    const payload = JSON.parse(readFileSync(paths.registry, "utf8"));
    expect(payload.schema_version).toBe(2);
    expect(payload.stations).toEqual([saved.toRecord()]);
    expect(readdirSync(paths.dataDir).filter((name) => name.startsWith(".stations.json."))).toEqual([]);
  });

  test("duplicate youtube id is rejected", async () => {
    await store.add(station());
    await expect(store.add(station("abcdefghijk", "Another name"))).rejects.toBeInstanceOf(ConflictError);
  });

  test("names are unique after casefold and trim", async () => {
    await store.add(station("abcdefghijk", "Morrowind"));
    await expect(store.add(station("lmnopqrstuv", "  MORROWIND  "))).rejects.toBeInstanceOf(ConflictError);
  });

  test("replace preserves position and delete returns station", async () => {
    const first = station();
    const second = station("lmnopqrstuv", "Second");
    await store.add(first);
    await store.add(second);
    const renamed = first.withName("Renamed", "2026-08-18T19:00:00Z");

    await store.replace(renamed);
    const deleted = await store.delete(second.youtubeId);

    expect(store.list()).toEqual([renamed]);
    expect(deleted).toEqual(second);
  });

  test("version one registry reads back with no play history", () => {
    writeLegacy();

    const stations = store.list();

    expect(stations.map((item) => item.name)).toEqual(["TES Morrowind Lo-Fi"]);
    expect(stations[0]?.lastPlayedAt).toBeNull();
  });

  test("ISC-12: the next mutation rewrites a version one registry as version two", async () => {
    writeLegacy();

    await store.add(station("lmnopqrstuv", "Claude FM"));

    const payload = JSON.parse(readFileSync(paths.registry, "utf8"));
    expect(payload.schema_version).toBe(2);
    expect(payload.stations).toHaveLength(2);
    expect(payload.stations.every((record: Record<string, unknown>) => "last_played_at" in record)).toBe(true);
  });

  test("a played station survives a registry round trip", async () => {
    const played = station().withLastPlayed("2026-08-21T09:00:00Z");

    await store.add(played);

    expect(store.list()).toEqual([played]);
    expect(store.list()[0]?.lastPlayedAt).toBe("2026-08-21T09:00:00Z");
  });

  test("unknown schema is rejected", () => {
    paths.ensureDataDirs();
    writeFileSync(paths.registry, JSON.stringify({ schema_version: 99, stations: [] }), "utf8");

    expect(() => store.list()).toThrow(StorageError);
  });

  test("audio path rejects parent traversal and nested names", () => {
    paths.ensureDataDirs();

    for (const unsafe of ["../outside.webm", "nested/file.webm", "/tmp/file.webm"]) {
      expect(() => paths.resolveAudio(unsafe)).toThrow(UnsafePathError);
    }
    expect(paths.resolveAudio("abcdefghijk.webm")).toBe(path.join(paths.audioDir, "abcdefghijk.webm"));
  });

  test("operation lock creates its lock file while held", async () => {
    await operationLock(paths, () => {
      expect(existsSync(paths.lockFile)).toBe(true);
    });
    expect(existsSync(paths.lockFile)).toBe(false);
  });

  test("a store mutation can run inside the operation lock without deadlocking", async () => {
    await withTimeout(
      operationLock(paths, async () => {
        await store.add(station());
      }),
      2000,
      "nested operation lock deadlocked",
    );

    expect(store.list()).toEqual([station()]);
    await operationLock(paths, () => {
      expect(existsSync(paths.lockFile)).toBe(true);
    });
  });
});

describe("registry byte compatibility with 0.2.0", () => {
  test("ISC-21: a schema 2 registry written by Python 0.2.0 round-trips byte-identical through a no-op replace", async () => {
    const paths = roots.paths();
    paths.ensureDataDirs();
    copyFileSync(FIXTURE_REGISTRY, paths.registry);
    const before = readFileSync(paths.registry);
    const store = new StationStore(paths);

    for (const saved of store.list()) {
      await store.replace(saved);
    }

    expect(readFileSync(paths.registry).equals(before)).toBe(true);
  });

  test("ISC-21: a no-op rename through the service leaves the registry byte-identical", async () => {
    const paths = roots.paths();
    paths.ensureDataDirs();
    copyFileSync(FIXTURE_REGISTRY, paths.registry);
    const before = readFileSync(paths.registry);
    const store = new StationStore(paths);
    const target = store.list().find((item) => item.name === "Claude FM") as Station;
    const service = new RadioService(paths, {
      store,
      youtube: new FakeYouTubeClient(() => undefined),
      player: new FakePlayer(),
      clock: () => target.updatedAt,
    });

    await service.rename("Claude FM", "Claude FM", { exact: true });

    expect(readFileSync(paths.registry).equals(before)).toBe(true);
  });

  test("non-ASCII names are written unescaped, as Python's ensure_ascii=False did", async () => {
    const paths = roots.paths();
    const store = new StationStore(paths);
    await store.add(downloadedStation("ラジオ", "radiojp_001"));

    expect(readFileSync(paths.registry, "utf8")).toContain('"name": "ラジオ"');
  });

  test("the registry file is private to the user", async () => {
    const paths = roots.paths();
    await new StationStore(paths).add(station());
    const { statSync } = await import("node:fs");

    expect(statSync(paths.registry).mode & 0o777).toBe(0o600);
  });
});

describe("RuntimeStoreTests", () => {
  test("runtime state round trip and clear", () => {
    const paths = roots.paths();
    const store = new RuntimeStore(paths);
    const state: RuntimeState = {
      youtube_id: "abcdefghijk",
      station_name: "Morrowind",
      kind: "downloaded",
      pid: 123,
      socket_path: paths.socket,
      started_at: "2026-08-18T18:00:00Z",
      state: "starting",
    };

    store.write(state);
    expect(store.read()).toEqual(state);
    store.clear();
    expect(store.read()).toBeNull();
  });

  test("a corrupt runtime file is a StorageError, not a crash", () => {
    const paths = roots.paths();
    mkdirSync(paths.cacheDir, { recursive: true });
    writeFileSync(paths.runtime, "{not json", "utf8");

    expect(() => new RuntimeStore(paths).read()).toThrow(StorageError);
  });
});

describe("StationValidationTests", () => {
  test("station name rejects empty and control characters", () => {
    for (const name of ["", "   ", "bad\nname", "bad\tname"]) {
      expect(() => station("abcdefghijk", name)).toThrow(ValidationError);
    }
  });

  test("live station has no audio filename", () => {
    const live = Station.live({
      youtubeId: "abcdefghijk",
      name: "Claude FM",
      canonicalUrl: "https://www.youtube.com/watch?v=abcdefghijk",
      liveStatus: "is_live",
      sourceTitle: "Claude FM",
      now: "2026-08-18T18:00:00Z",
    });

    expect(live.kind).toBe("live");
    expect(live.audioFilename).toBeNull();
  });
});
