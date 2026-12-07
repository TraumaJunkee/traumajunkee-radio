import { describe, expect, test } from "bun:test";

import { applyRightClick, runClickCommand, type ClickService } from "../src/click.js";
import { NotFoundError, PlayerError } from "../src/errors.js";
import { stoppedStatus, type PlaybackStatus, type Station } from "../src/models.js";
import { NAVIGATION_HINT, ACCELERATOR_HINT } from "../src/picker.js";
import { downloadedStation, liveStation, playing } from "./helpers.js";

const alpha = downloadedStation("Alpha", "aaaaaaaaaaa");
const bravo = liveStation("Bravo", "bbbbbbbbbbb");

class FakeClickService implements ClickService {
  calls: string[] = [];
  status: PlaybackStatus = stoppedStatus();
  failWith: Error | null = null;

  constructor(private readonly stations: Station[] = [alpha, bravo]) {}

  listStations(): Station[] {
    return this.stations;
  }

  async statusUnderLock(): Promise<PlaybackStatus> {
    this.calls.push("status");
    return this.status;
  }

  async play(query: string, options: { exact: boolean }): Promise<void> {
    this.calls.push(`play:${query}:${options.exact}`);
    if (this.failWith) {
      throw this.failWith;
    }
    const station = this.stations.find((candidate) => candidate.name === query) as Station;
    this.status = playing(station);
  }

  async pause(): Promise<void> {
    this.calls.push("pause");
    this.status = { ...this.status, state: "paused", paused: true };
  }

  async resume(): Promise<void> {
    this.calls.push("resume");
    this.status = { ...this.status, state: "playing", paused: false };
  }
}

describe("ISC-34: right-clicking a station that is not playing starts it", () => {
  test("by exact name, whether the player is stopped or on another station", async () => {
    const stopped = new FakeClickService();
    expect(await applyRightClick(stopped, "station", "aaaaaaaaaaa")).toBe("played");
    expect(stopped.calls).toEqual(["status", "play:Alpha:true"]);

    const other = new FakeClickService();
    other.status = playing(alpha);
    expect(await applyRightClick(other, "station", "bbbbbbbbbbb")).toBe("played");
    expect(other.calls).toEqual(["status", "play:Bravo:true"]);
  });
});

describe("ISC-35: right-clicking the playing station toggles pause and resume", () => {
  test("playing pauses, paused resumes", async () => {
    const service = new FakeClickService();
    service.status = playing(alpha);

    expect(await applyRightClick(service, "station", "aaaaaaaaaaa")).toBe("paused");
    expect(await applyRightClick(service, "station", "aaaaaaaaaaa")).toBe("resumed");
    expect(await applyRightClick(service, "station", "aaaaaaaaaaa")).toBe("paused");
    expect(service.calls.filter((call) => call !== "status")).toEqual(["pause", "resume", "pause"]);
  });

  test("it never plays or restarts the station it is toggling", async () => {
    const service = new FakeClickService();
    service.status = playing(alpha, true);

    await applyRightClick(service, "station", "aaaaaaaaaaa");

    expect(service.calls.some((call) => call.startsWith("play"))).toBe(false);
  });
});

describe("a right-click on anything else does nothing", () => {
  test("action rows, unknown keys and stations that were deleted", async () => {
    const service = new FakeClickService();
    service.status = playing(alpha);

    expect(await applyRightClick(service, "action", "quit")).toBe("ignored");
    expect(await applyRightClick(service, "action", "playback")).toBe("ignored");
    expect(await applyRightClick(service, "playback", "pause")).toBe("ignored");
    expect(await applyRightClick(service, "station", "zzzzzzzzzzz")).toBe("ignored");
    expect(await applyRightClick(service, "", "")).toBe("ignored");
    expect(service.calls).toEqual([]);
  });
});

describe("the hidden __click command", () => {
  const environ = { FZF_SOCK: "/tmp/does-not-matter/fzf.sock" };

  const run = async (
    service: FakeClickService,
    args: string[],
    env: Record<string, string> = environ,
    selfCommand?: readonly string[],
  ) => {
    const posts: Array<{ socketPath: string; action: string }> = [];
    const code = await runClickCommand(args, {
      service,
      environ: env,
      ...(selfCommand ? { selfCommand } : {}),
      post: async (socketPath, action) => {
        posts.push({ socketPath, action });
        return true;
      },
    });
    return { code, posts };
  };

  test("after playing it redraws the menu header with the new state", async () => {
    const { code, posts } = await run(new FakeClickService(), ["station", "aaaaaaaaaaa"]);

    expect(code).toBe(0);
    expect(posts).toEqual([
      { socketPath: environ.FZF_SOCK, action: `change-header:Now playing: Alpha\n${NAVIGATION_HINT}` },
    ]);
  });

  test("after pausing, the header says Paused", async () => {
    const service = new FakeClickService();
    service.status = playing(alpha);

    const { posts } = await run(service, ["station", "aaaaaaaaaaa"]);

    expect(posts[0]?.action).toStartWith("change-header:Paused: Alpha\n");
  });

  test("the accelerator hint appears only when the menu armed those keys", async () => {
    const armed = new FakeClickService();
    armed.status = playing(alpha);
    const { posts } = await run(armed, ["--accelerators", "station", "aaaaaaaaaaa"]);
    expect(posts[0]?.action).toBe(`change-header:Paused: Alpha\n${NAVIGATION_HINT}\n${ACCELERATOR_HINT}`);

    const unarmed = await run(new FakeClickService(), ["station", "aaaaaaaaaaa"]);
    expect(unarmed.posts[0]?.action).not.toContain("ctrl-o");
  });

  test("a station name full of fzf syntax goes into the header as plain text", async () => {
    const odd = downloadedStation("A+execute-silent(touch x),reload(y)", "ccccccccccc");
    const service = new FakeClickService([odd]);

    const { posts } = await run(service, ["station", "ccccccccccc"]);

    // change-header takes everything after its colon as the header, so nothing after it is an action.
    expect(posts[0]?.action).toStartWith("change-header:Now playing: A+execute-silent(touch x),reload(y)\n");
    expect(posts.length).toBe(1);
  });

  test("a failure shows in the header above the real state and exits 1", async () => {
    const service = new FakeClickService();
    service.failWith = new PlayerError("mpv exited before playback started.\nSee the log \u001b[31mat x");

    const { code, posts } = await run(service, ["station", "aaaaaaaaaaa"]);

    expect(code).toBe(1);
    expect(posts[0]?.action).toBe(`change-header:Error: mpv exited before playback started. See the log  [31mat x\n${NAVIGATION_HINT}`);
  });

  test("an error that is not ours is labelled internal", async () => {
    const service = new FakeClickService();
    service.failWith = new TypeError("boom");

    const { code, posts } = await run(service, ["station", "aaaaaaaaaaa"]);

    expect(code).toBe(1);
    expect(posts[0]?.action).toStartWith("change-header:Internal error: boom\n");
  });

  test("a long error is cut to one short line", async () => {
    const service = new FakeClickService();
    service.failWith = new NotFoundError("x".repeat(500));

    const { posts } = await run(service, ["station", "aaaaaaaaaaa"]);

    const header = (posts[0]?.action as string).slice("change-header:".length);
    expect((header.split("\n")[0] as string).length).toBeLessThanOrEqual("Error: ".length + 200);
  });

  test("a click on another kind of row posts nothing and exits 0", async () => {
    const { code, posts } = await run(new FakeClickService(), ["action", "quit"]);

    expect(code).toBe(0);
    expect(posts).toEqual([]);
  });

  test("without a control socket it still acts, and posts nothing", async () => {
    const service = new FakeClickService();
    const { code, posts } = await run(service, ["station", "aaaaaaaaaaa"], {});

    expect(code).toBe(0);
    expect(posts).toEqual([]);
    expect(service.calls).toContain("play:Alpha:true");
  });

  test("a socket that is already gone is not an error", async () => {
    const code = await runClickCommand(["station", "aaaaaaaaaaa"], {
      service: new FakeClickService(),
      environ,
      post: async () => {
        throw new Error("connect ENOENT");
      },
    });
    expect(code).toBe(0);
  });
});

describe("ISC-38: the click reloads the list rows", () => {
  const environ = { FZF_SOCK: "/tmp/does-not-matter/fzf.sock" };
  const SELF = ["/usr/local/bin/node", "/opt/o'neil/cli.js"];

  const run = async (service: FakeClickService, args: string[], selfCommand: readonly string[] | null = SELF) => {
    const posts: Array<{ socketPath: string; action: string }> = [];
    const code = await runClickCommand(args, {
      service,
      environ,
      ...(selfCommand ? { selfCommand } : {}),
      post: async (socketPath, action) => {
        posts.push({ socketPath, action });
        return true;
      },
    });
    return { code, posts };
  };

  test("after the header, a reload-sync of the hidden rows command, quoted for the shell", async () => {
    const { posts } = await run(new FakeClickService(), ["station", "aaaaaaaaaaa"]);

    expect(posts.map((post) => post.action.split(":")[0])).toEqual(["change-header", "reload-sync"]);
    expect(posts[1]?.action).toBe("reload-sync:'/usr/local/bin/node' '/opt/o'\\''neil/cli.js' __rows");
    expect(posts.every((post) => post.socketPath === environ.FZF_SOCK)).toBe(true);
  });

  test("the reload is sent after a failed action too, because the state may have changed", async () => {
    const service = new FakeClickService();
    service.failWith = new PlayerError("no");

    const { code, posts } = await run(service, ["station", "aaaaaaaaaaa"]);

    expect(code).toBe(1);
    expect(posts.map((post) => post.action.split(":")[0])).toEqual(["change-header", "reload-sync"]);
  });

  test("a click that does nothing reloads nothing", async () => {
    expect((await run(new FakeClickService(), ["action", "quit"])).posts).toEqual([]);
  });

  test("without a way to run this program again there is no reload", async () => {
    const { posts } = await run(new FakeClickService(), ["station", "aaaaaaaaaaa"], null);
    expect(posts.map((post) => post.action.split(":")[0])).toEqual(["change-header"]);
  });
});
