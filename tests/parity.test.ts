import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { StringInput, TextCollector } from "../src/io.js";
import { main } from "../src/main.js";
import { TempRoots, closeServer, startFakeMpvSocket } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

const FIXTURES = path.join(import.meta.dir, "fixtures");

interface Case {
  id: string;
  argv: string[];
  runtime?: string;
}

const cases = JSON.parse(readFileSync(path.join(FIXTURES, "cases.json"), "utf8")) as Case[];
const index = JSON.parse(readFileSync(path.join(FIXTURES, "golden", "index.json"), "utf8")) as Record<
  string,
  { exit: number; stderr: string }
>;

/**
 * Every golden file was written by the Python 0.2.0 CLI against the same fixture library
 * (tests/fixtures/README.md says how). Matching them byte for byte is what makes the
 * port a drop-in for scripts that parse this output.
 */
describe("ISC-11: output is byte-identical to Python 0.2.0 for one fixture registry", () => {
  for (const testCase of cases) {
    test(testCase.id, async () => {
      const root = roots.make();
      const dataDir = path.join(root, "data");
      const cacheDir = path.join(root, "cache");
      mkdirSync(dataDir, { recursive: true });
      mkdirSync(cacheDir, { recursive: true });
      copyFileSync(path.join(FIXTURES, "library", "stations.json"), path.join(dataDir, "stations.json"));
      let server: Awaited<ReturnType<typeof startFakeMpvSocket>> | null = null;
      if (testCase.runtime) {
        copyFileSync(path.join(FIXTURES, "runtime", `${testCase.runtime}.json`), path.join(cacheDir, "current.json"));
        const paused = testCase.runtime === "paused";
        server = await startFakeMpvSocket(path.join(cacheDir, "mpv.sock"), () => paused);
      }

      try {
        const stdout = new TextCollector();
        const stderr = new TextCollector();
        const code = await main(testCase.argv, {
          environ: { TRAUMAJUNKEE_RADIO_DATA_DIR: dataDir, TRAUMAJUNKEE_RADIO_CACHE_DIR: cacheDir },
          stdin: new StringInput(""),
          stdout,
          stderr,
        });

        const expected = index[testCase.id] as { exit: number; stderr: string };
        let golden = readFileSync(path.join(FIXTURES, "golden", `${testCase.id}.out`), "utf8");
        if (testCase.id === "help") {
          // The one deliberate difference from 0.2.0: --help also lists the setup command.
          const deleteLine = "    delete          delete a station and its managed audio\n";
          golden = golden.replace(deleteLine, `${deleteLine}    setup           check for mpv, yt-dlp and fzf and install what is missing\n`);
        }
        const goldenBytes = Buffer.from(golden, "utf8");
        expect(code).toBe(expected.exit);
        expect(stderr.text).toBe(expected.stderr);
        expect(Buffer.from(stdout.text, "utf8").equals(goldenBytes)).toBe(true);
      } finally {
        if (server) {
          await closeServer(server);
        }
      }
    });
  }

  test("the case list covers list, search and status as the criterion names", () => {
    const ids = cases.map((item) => item.id);
    expect(ids).toContain("list-json");
    expect(ids.filter((id) => id.startsWith("search-") && id.endsWith("-json")).length).toBeGreaterThanOrEqual(4);
    expect(ids.filter((id) => id.startsWith("status-") && id.endsWith("-json")).length).toBeGreaterThanOrEqual(4);
  });
});
