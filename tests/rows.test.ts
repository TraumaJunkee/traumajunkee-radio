import { afterEach, describe, expect, test } from "bun:test";

import { StringInput, TextCollector } from "../src/io.js";
import { main } from "../src/main.js";
import { RadioService } from "../src/app.js";
import { stoppedStatus, type PlaybackStatus, type Station } from "../src/models.js";
import { mainMenuItems, pickerRow } from "../src/picker.js";
import { stationMenuOrder } from "../src/ordering.js";
import { AppPaths } from "../src/paths.js";
import { StationStore } from "../src/storage.js";
import { runRowsCommand } from "../src/rows.js";
import { TempRoots, downloadedStation, liveStation, playing } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

const alpha = downloadedStation("Alpha", "aaaaaaaaaaa", { lastPlayedAt: "2026-12-01T10:00:00Z" });
const bravo = liveStation("Bravo", "bbbbbbbbbbb");
const charlie = downloadedStation("Charlie", "ccccccccccc", { lastPlayedAt: "2026-12-05T10:00:00Z" });
const stations: Station[] = [alpha, bravo, charlie];

const rowsFor = async (playback: PlaybackStatus): Promise<{ code: number; text: string }> => {
  const out = new TextCollector();
  const code = await runRowsCommand({ listStations: () => stations, statusUnderLock: async () => playback }, out);
  return { code, text: out.text };
};

const labelsOf = (text: string): string[] => text.split("\n").filter(Boolean).map((row) => row.split("\t")[2] as string);

describe("ISC-38: the hidden __rows command prints the rows the menu would show now", () => {
  test("nothing playing: most recently played first, then never played", async () => {
    const { code, text } = await rowsFor(stoppedStatus());

    expect(code).toBe(0);
    expect(labelsOf(text)).toEqual(["Charlie", "Alpha", "Bravo", "Add a station", "Rename a station", "Delete a station", "Quit"]);
  });

  test("a station playing: the Playback controls row names it and it leads the stations", async () => {
    const { text } = await rowsFor(playing(bravo));

    expect(labelsOf(text)).toEqual([
      "Playback controls: Bravo",
      "Bravo",
      "Charlie",
      "Alpha",
      "Add a station",
      "Rename a station",
      "Delete a station",
      "Quit",
    ]);
  });

  test("the rows are byte for byte what the session would hand to fzf", async () => {
    for (const playback of [stoppedStatus(), playing(alpha), playing(charlie, true)]) {
      const expected = mainMenuItems(stationMenuOrder(stations, { nowPlayingId: playback.youtubeId }), playback)
        .map(pickerRow)
        .join("");
      expect((await rowsFor(playback)).text).toBe(expected);
    }
  });

  test("each row is kind, key and label separated by tabs, ending in a newline", async () => {
    const { text } = await rowsFor(playing(alpha));

    for (const row of text.split("\n").filter(Boolean)) {
      expect(row.split("\t").length).toBe(3);
    }
    expect(text.endsWith("\n")).toBe(true);
    expect(text.split("\n")[0]).toBe("action\tplayback\tPlayback controls: Alpha");
  });

  test("a failure prints nothing and exits 1, so fzf keeps what it has", async () => {
    const out = new TextCollector();
    const code = await runRowsCommand(
      {
        listStations: () => {
          throw new Error("registry unreadable");
        },
        statusUnderLock: async () => stoppedStatus(),
      },
      out,
    );

    expect(code).toBe(1);
    expect(out.text).toBe("");
  });
});

describe("the __rows command through main", () => {
  test("reads the real registry and prints the rows, with nothing playing", async () => {
    const root = roots.make();
    const paths = AppPaths.forTest(root);
    paths.ensureDataDirs();
    const store = new StationStore(paths);
    await store.add(alpha);
    await store.add(charlie);
    const stdout = new TextCollector();
    const stderr = new TextCollector();

    const code = await main(["__rows"], {
      environ: { TRAUMAJUNKEE_RADIO_DATA_DIR: paths.dataDir, TRAUMAJUNKEE_RADIO_CACHE_DIR: paths.cacheDir },
      stdin: new StringInput(""),
      stdout,
      stderr,
      serviceFactory: (appPaths) => new RadioService(appPaths),
    });

    expect(code).toBe(0);
    expect(stderr.text).toBe("");
    expect(labelsOf(stdout.text)).toEqual(["Charlie", "Alpha", "Add a station", "Rename a station", "Delete a station", "Quit"]);
  });
});
