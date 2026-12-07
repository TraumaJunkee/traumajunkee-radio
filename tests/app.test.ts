import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { RadioService } from "../src/app.js";
import {
  AmbiguousMatchError,
  DuplicateStationError,
  NotFoundError,
  PlayerError,
  ReplayProcessingError,
  UpcomingStreamError,
} from "../src/errors.js";
import type { Station } from "../src/models.js";
import { AppPaths } from "../src/paths.js";
import { StationStore } from "../src/storage.js";
import type { SourceInfo } from "../src/youtube.js";
import { FakePlayer, FakeYouTubeClient, TempRoots, deferred, waitUntil, withTimeout } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

interface Harness {
  paths: AppPaths;
  store: StationStore;
  youtube: FakeYouTubeClient;
  player: FakePlayer;
  service: RadioService;
}

function harness(root = roots.make()): Harness {
  const paths = AppPaths.forTest(root);
  const youtube = new FakeYouTubeClient((filename) => {
    mkdirSync(paths.audioDir, { recursive: true });
    writeFileSync(path.join(paths.audioDir, filename), "audio");
  });
  const store = new StationStore(paths);
  const player = new FakePlayer();
  let minute = 0;
  const service = new RadioService(paths, {
    store,
    youtube,
    player,
    clock: () => `2026-08-18T18:${String(minute++).padStart(2, "0")}:00Z`,
  });
  return { paths, store, youtube, player, service };
}

const VIDEO_URL = "https://youtu.be/abcdefghijk?si=tracking";
const LIVE_URL = "https://www.youtube.com/live/lmnopqrstuv";

describe("RadioServiceTests", () => {
  let h: Harness;

  beforeEach(() => {
    h = harness();
    h.youtube.setSource(VIDEO_URL, { youtubeId: "abcdefghijk", status: "not_live", title: "Morrowind original" });
    h.youtube.setSource(LIVE_URL, { youtubeId: "lmnopqrstuv", status: "is_live", title: "Claude FM original" });
  });

  const addVideo = async (name = "Morrowind Lo-Fi"): Promise<Station> => (await h.service.add(VIDEO_URL, name)).station;
  const addLive = async (name = "Claude FM"): Promise<Station> => (await h.service.add(LIVE_URL, name)).station;

  test("add downloaded station commits after download", async () => {
    const result = await h.service.add(VIDEO_URL, "Morrowind Lo-Fi");

    expect(result.created).toBe(true);
    expect(result.station.kind).toBe("downloaded");
    expect(result.station.audioFilename).toBe("abcdefghijk.webm");
    expect(h.store.findByYoutubeId("abcdefghijk")).toEqual(result.station);
    expect(existsSync(h.paths.resolveAudio("abcdefghijk.webm"))).toBe(true);
  });

  test("add live station does not download", async () => {
    const result = await h.service.add(LIVE_URL, "Claude FM");

    expect(result.station.kind).toBe("live");
    expect(result.station.liveStatus).toBe("is_live");
    expect(h.youtube.downloadCalls).toEqual([]);
  });

  test("duplicate id does not download twice", async () => {
    const existing = await addVideo();
    const duplicateUrl = "https://www.youtube.com/watch?v=abcdefghijk&list=PL123";
    h.youtube.sources.set(duplicateUrl, h.youtube.sources.get(VIDEO_URL) as SourceInfo);

    const error = await h.service.add(duplicateUrl, "Another name").catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DuplicateStationError);
    expect((error as DuplicateStationError).station).toEqual(existing);
    expect(h.youtube.downloadCalls).toHaveLength(1);
  });

  test("live station becomes downloaded when replay is ready", async () => {
    const live = await addLive();
    h.youtube.sources.set(live.canonicalUrl, {
      youtubeId: live.youtubeId,
      canonicalUrl: live.canonicalUrl,
      title: live.sourceTitle,
      liveStatus: "was_live",
    });

    const result = await h.service.play("Claude FM");

    expect(result.downloadedNow).toBe(true);
    const converted = h.store.findByYoutubeId(live.youtubeId) as Station;
    expect(converted.kind).toBe("downloaded");
    expect(converted.createdAt).toBe(live.createdAt);
    expect(h.player.events.slice(-2)).toEqual(["stop", "start:Claude FM"]);
  });

  test("upcoming and processing live streams do not start", async () => {
    for (const [status, errorType] of [
      ["is_upcoming", UpcomingStreamError],
      ["post_live", ReplayProcessingError],
    ] as const) {
      const local = harness();
      const source = local.youtube.setSource(LIVE_URL, { youtubeId: "lmnopqrstuv", status, title: "Scheduled" });
      await local.service.add(LIVE_URL, "Scheduled");
      local.youtube.sources.set(source.canonicalUrl, source);

      await expect(local.service.play("Scheduled")).rejects.toBeInstanceOf(errorType);
      expect(local.player.events).toEqual([]);
    }
  });

  test("missing downloaded audio is recovered", async () => {
    const station = await addVideo();
    const { unlinkSync } = await import("node:fs");
    unlinkSync(h.paths.resolveAudio(station.audioFilename as string));

    const result = await h.service.play("Morrowind");

    expect(result.downloadedNow).toBe(true);
    expect(h.youtube.downloadCalls).toHaveLength(2);
    expect(existsSync(h.paths.resolveAudio(station.audioFilename as string))).toBe(true);
  });

  test("switch stops current station before starting next", async () => {
    await addVideo("First");
    await addLive("Second");

    await h.service.play("First");
    await h.service.play("Second");

    expect(h.player.events.slice(-2)).toEqual(["stop", "start:Second"]);
  });

  test("rename and delete manage metadata and audio", async () => {
    const station = await addVideo();

    const renamed = await h.service.rename("morrowind", "TES Radio");
    const deleted = await h.service.delete("TES Radio");

    expect(renamed.name).toBe("TES Radio");
    expect(deleted.youtubeId).toBe(station.youtubeId);
    expect(h.store.list()).toEqual([]);
    expect(existsSync(h.paths.resolveAudio(station.audioFilename as string))).toBe(false);
  });

  test("delete active station stops before removal", async () => {
    const station = await addVideo();
    await h.service.play(station.name);
    h.player.events.length = 0;

    await h.service.delete(station.name);

    expect(h.player.events).toEqual(["stop"]);
  });

  test("query errors preserve candidates", async () => {
    await addVideo("Morrowind Lo-Fi");
    const otherUrl = "https://youtu.be/123456789ab";
    h.youtube.setSource(otherUrl, { youtubeId: "123456789ab", status: "not_live", title: "Ambience" });
    await h.service.add(otherUrl, "Morrowind Ambience");

    const ambiguous = (() => {
      try {
        h.service.resolve("morrowind");
        return null;
      } catch (error) {
        return error;
      }
    })();

    expect(ambiguous).toBeInstanceOf(AmbiguousMatchError);
    expect((ambiguous as AmbiguousMatchError).candidates).toHaveLength(2);
    expect(() => h.service.resolve("jazz")).toThrow(NotFoundError);
  });

  test("playback controls delegate to player", async () => {
    expect((await h.service.status()).state).toBe("stopped");
    await h.service.pause();
    await h.service.resume();
    await h.service.restart();
    await h.service.stop();
    expect(h.player.events).toEqual(["pause", "resume", "restart", "stop"]);
  });

  test("play records when the station last played", async () => {
    const station = await addVideo();
    expect(station.lastPlayedAt).toBeNull();

    const result = await h.service.play("Morrowind Lo-Fi");

    expect(result.station.lastPlayedAt).not.toBeNull();
    const stored = h.store.findByYoutubeId(station.youtubeId) as Station;
    expect(stored.lastPlayedAt).toBe(result.station.lastPlayedAt);
  });

  test("a failed start leaves the play history untouched", async () => {
    const station = await addVideo();
    h.player.startError = new PlayerError("mpv exited before playback started");

    await expect(h.service.play("Morrowind Lo-Fi")).rejects.toBeInstanceOf(PlayerError);

    expect((h.store.findByYoutubeId(station.youtubeId) as Station).lastPlayedAt).toBeNull();
  });

  test("replaying moves the timestamp forward without touching updated_at", async () => {
    const station = await addVideo();
    const first = (await h.service.play("Morrowind Lo-Fi")).station;
    const second = (await h.service.play("Morrowind Lo-Fi")).station;

    expect((first.lastPlayedAt as string) < (second.lastPlayedAt as string)).toBe(true);
    expect(second.updatedAt).toBe(station.updatedAt);
  });

  test("rename does not disturb the play history", async () => {
    await addVideo();
    const played = (await h.service.play("Morrowind Lo-Fi")).station;

    const renamed = await h.service.rename("Morrowind Lo-Fi", "TES Radio");

    expect(renamed.lastPlayedAt).toBe(played.lastPlayedAt);
    expect(renamed.updatedAt).not.toBe(played.updatedAt);
  });

  test("search returns every match without playing", async () => {
    await addVideo();
    await addLive();

    expect(h.service.search("morrow").map((item) => item.name)).toEqual(["Morrowind Lo-Fi"]);
    expect(h.service.search("nothing here")).toEqual([]);
    expect(h.service.search("Morrowind Lo-Fi", { exact: true })[0]?.name).toBe("Morrowind Lo-Fi");
    expect(h.player.events).toEqual([]);
  });
});

describe("downloads happen outside the operation lock (F2 defect 2)", () => {
  let h: Harness;
  const OTHER_URL = "https://youtu.be/123456789ab";

  beforeEach(() => {
    h = harness();
    h.youtube.setSource(VIDEO_URL, { youtubeId: "abcdefghijk", status: "not_live", title: "Morrowind original" });
    h.youtube.setSource(OTHER_URL, { youtubeId: "123456789ab", status: "not_live", title: "Ambience" });
    h.youtube.setSource(LIVE_URL, { youtubeId: "lmnopqrstuv", status: "is_live", title: "Claude FM original" });
  });

  test("ISC-16: a rename completes while an add is still downloading", async () => {
    await h.service.add(OTHER_URL, "Ambience");
    const gate = deferred();
    h.youtube.downloadGate = gate.promise;
    let started = false;
    h.youtube.onDownloadStarted = () => {
      started = true;
    };

    const slowAdd = h.service.add(VIDEO_URL, "Morrowind Lo-Fi");
    await waitUntil(() => started, 3000, "the download to start");

    const renamed = await withTimeout(
      h.service.rename("Ambience", "Ambience Renamed"),
      2000,
      "rename waited for the download",
    );
    expect(renamed.name).toBe("Ambience Renamed");
    expect(h.service.listStations().map((item) => item.name)).toEqual(["Ambience Renamed"]);

    gate.resolve();
    const added = await slowAdd;
    expect(added.station.name).toBe("Morrowind Lo-Fi");
    expect(h.service.listStations().map((item) => item.name)).toEqual(["Ambience Renamed", "Morrowind Lo-Fi"]);
  });

  test("a second add and a delete also proceed while a download is running", async () => {
    await h.service.add(LIVE_URL, "Claude FM");
    const gate = deferred();
    h.youtube.downloadGate = gate.promise;
    let started = false;
    h.youtube.onDownloadStarted = () => {
      started = true;
    };

    const slowAdd = h.service.add(VIDEO_URL, "Morrowind Lo-Fi");
    await waitUntil(() => started, 3000, "the download to start");
    h.youtube.downloadGate = null;

    await withTimeout(h.service.delete("Claude FM"), 2000, "delete waited for the download");
    await withTimeout(h.service.add(OTHER_URL, "Ambience"), 2000, "another add waited for the download");

    gate.resolve();
    await slowAdd;
    expect(h.service.listStations().map((item) => item.name).sort()).toEqual(["Ambience", "Morrowind Lo-Fi"]);
  });

  test("a rename completes while play is recovering missing audio", async () => {
    const saved = (await h.service.add(VIDEO_URL, "Morrowind Lo-Fi")).station;
    await h.service.add(OTHER_URL, "Ambience");
    const { unlinkSync } = await import("node:fs");
    unlinkSync(h.paths.resolveAudio(saved.audioFilename as string));
    const gate = deferred();
    h.youtube.downloadGate = gate.promise;
    let started = false;
    h.youtube.onDownloadStarted = () => {
      started = true;
    };
    h.youtube.downloadCalls.length = 0;

    const slowPlay = h.service.play("Morrowind Lo-Fi");
    await waitUntil(() => started, 3000, "the recovery download to start");

    await withTimeout(h.service.rename("Ambience", "Ambience Renamed"), 2000, "rename waited for the download");

    gate.resolve();
    const result = await slowPlay;
    expect(result.downloadedNow).toBe(true);
    expect(h.player.events.at(-1)).toBe("start:Morrowind Lo-Fi");
  });

  test("two commands adding the same video: one wins, the other reports a duplicate, and the winner's audio survives", async () => {
    const gate = deferred();
    h.youtube.downloadGate = gate.promise;
    let starts = 0;
    h.youtube.onDownloadStarted = () => {
      starts += 1;
    };

    const first = h.service.add(VIDEO_URL, "First Name");
    const second = h.service.add(VIDEO_URL, "Second Name");
    await waitUntil(() => starts >= 1, 3000, "a download to start");
    gate.resolve();
    const outcomes = await Promise.allSettled([first, second]);

    const winners = outcomes.filter((outcome) => outcome.status === "fulfilled");
    const losers = outcomes.filter((outcome) => outcome.status === "rejected");
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect((losers[0] as PromiseRejectedResult).reason).toBeInstanceOf(DuplicateStationError);
    const stations = h.service.listStations();
    expect(stations).toHaveLength(1);
    // Both commands download to <id>.webm, so the loser's cleanup must not delete the
    // file the winner's station points at.
    expect(existsSync(h.paths.resolveAudio(stations[0]?.audioFilename as string))).toBe(true);
  });

  test("a lost race removes the loser's own download when it is a different file", async () => {
    h.youtube.uniqueFilenames = true;
    const gate = deferred();
    h.youtube.downloadGate = gate.promise;
    let starts = 0;
    h.youtube.onDownloadStarted = () => {
      starts += 1;
    };

    const first = h.service.add(VIDEO_URL, "First Name");
    const second = h.service.add(VIDEO_URL, "Second Name");
    await waitUntil(() => starts >= 1, 3000, "a download to start");
    gate.resolve();
    const outcomes = await Promise.allSettled([first, second]);

    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const stations = h.service.listStations();
    expect(stations).toHaveLength(1);
    expect(readdirSync(h.paths.audioDir)).toEqual([stations[0]?.audioFilename as string]);
  });

  test("a name collision after the download removes the downloaded file", async () => {
    await h.service.add(OTHER_URL, "Taken Name");

    await expect(h.service.add(VIDEO_URL, "taken name")).rejects.toThrow(/already in use/);

    expect(readdirSync(h.paths.audioDir).filter((file) => file.startsWith("abcdefghijk"))).toEqual([]);
  });

  test("deleting a station while play is downloading for it ends in not-found and leaves no orphan", async () => {
    const saved = (await h.service.add(VIDEO_URL, "Morrowind Lo-Fi")).station;
    const { unlinkSync } = await import("node:fs");
    unlinkSync(h.paths.resolveAudio(saved.audioFilename as string));
    const gate = deferred();
    h.youtube.downloadGate = gate.promise;
    let started = false;
    h.youtube.onDownloadStarted = () => {
      started = true;
    };

    const slowPlay = h.service.play("Morrowind Lo-Fi");
    const settled = slowPlay.then(
      () => null,
      (error: unknown) => error,
    );
    await waitUntil(() => started, 3000, "the recovery download to start");
    await withTimeout(h.service.delete("Morrowind Lo-Fi"), 2000, "delete waited for the download");
    gate.resolve();

    expect(await settled).toBeInstanceOf(NotFoundError);
    expect(h.player.events).toEqual([]);
    expect(existsSync(h.paths.resolveAudio(saved.audioFilename as string))).toBe(false);
  });
});
