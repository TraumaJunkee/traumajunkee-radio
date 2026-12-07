import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { RadioService } from "../src/app.js";
import { ExitCode } from "../src/errors.js";
import { StringInput, TextCollector } from "../src/io.js";
import { main } from "../src/main.js";
import { AppPaths } from "../src/paths.js";
import { HOMEBREW_BIN_DIRS, REQUIRED_TOOLS, brewCommand, checkTools, homebrewDirs, pathWithHomebrew, runBrewInTerminal, type BrewRunner } from "../src/setup.js";
import { ScriptedPicker, TempRoots } from "./helpers.js";

const roots = new TempRoots();
afterEach(() => roots.cleanup());

/** A sandbox: one directory is the whole PATH, and brew in it is a script that records its argv. */
class Sandbox {
  readonly root = roots.make();
  readonly bin = path.join(this.root, "bin");
  readonly extra = path.join(this.root, "extra");
  readonly brewLog = path.join(this.root, "brew.log");

  constructor() {
    mkdirSync(this.bin);
    mkdirSync(this.extra);
  }

  tool(name: string, directory = this.bin): void {
    const file = path.join(directory, name);
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    chmodSync(file, 0o755);
  }

  /**
   * A fake brew. It appends one line per call (its arguments, tab separated), then makes each
   * formula after `install` appear as a tool in `bin` and exits with `status`.
   */
  brew(options: { status?: number; install?: boolean; directory?: string } = {}): void {
    const status = options.status ?? 0;
    const shouldInstall = options.install ?? true;
    const file = path.join(options.directory ?? this.bin, "brew");
    writeFileSync(
      file,
      `#!/bin/sh
printf '%s\\n' "$*" >> '${this.brewLog}'
if [ "$1" = install ] && [ '${shouldInstall}' = true ] && [ ${status} -eq 0 ]; then
  shift
  for formula in "$@"; do
    printf '#!/bin/sh\\nexit 0\\n' > '${this.bin}'/"$formula"
    chmod +x '${this.bin}'/"$formula"
  done
fi
exit ${status}
`,
    );
    chmodSync(file, 0o755);
  }

  get brewCalls(): string[] {
    return existsSync(this.brewLog) ? readFileSync(this.brewLog, "utf8").split("\n").filter(Boolean) : [];
  }

  /** Runs the real CLI entry in-process against this sandbox. */
  async run(
    argv: string[],
    options: { input?: string; tty?: boolean; runBrew?: BrewRunner; extraDirs?: string[] } = {},
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const stdout = new TextCollector();
    const stderr = new TextCollector();
    const code = await main(argv, {
      environ: {
        PATH: this.bin,
        TRAUMAJUNKEE_RADIO_DATA_DIR: path.join(this.root, "never", "data"),
        TRAUMAJUNKEE_RADIO_CACHE_DIR: path.join(this.root, "never", "cache"),
      },
      stdin: new StringInput(options.input ?? "", { isTTY: options.tty ?? false }),
      stdout,
      stderr,
      serviceFactory: () => {
        throw new Error("setup must not open the library");
      },
      setup: { extraDirs: options.extraDirs ?? [], ...(options.runBrew ? { runBrew: options.runBrew } : {}) },
    });
    return { code, stdout: stdout.text, stderr: stderr.text };
  }
}

const allTools = (box: Sandbox): void => REQUIRED_TOOLS.forEach((tool) => box.tool(tool.command));

describe("ISC-41: setup reports every required tool as found or missing", () => {
  test("the three tools are mpv, yt-dlp and fzf, with formulae of the same names", () => {
    expect(REQUIRED_TOOLS.map((tool) => tool.command)).toEqual(["mpv", "yt-dlp", "fzf"]);
    expect(REQUIRED_TOOLS.map((tool) => tool.formula)).toEqual(["mpv", "yt-dlp", "fzf"]);
  });

  test("each tool gets its own line, found with its path or missing", async () => {
    const box = new Sandbox();
    box.tool("mpv");
    box.tool("fzf");

    const { stdout } = await box.run(["setup"]);

    const lines = stdout.split("\n");
    expect(lines.find((line) => line.startsWith("mpv"))).toBe(`mpv     found    ${path.join(box.bin, "mpv")}`);
    expect(lines.find((line) => line.startsWith("yt-dlp"))).toBe("yt-dlp  missing");
    expect(lines.find((line) => line.startsWith("fzf"))).toBe(`fzf     found    ${path.join(box.bin, "fzf")}`);
  });

  test("a directory that is not executable does not count as found", () => {
    const box = new Sandbox();
    writeFileSync(path.join(box.bin, "mpv"), "not executable");
    mkdirSync(path.join(box.bin, "fzf"));

    const found = checkTools({ environ: { PATH: box.bin }, extraDirs: [] });

    expect(found.map((tool) => tool.path)).toEqual([null, null, null]);
  });

  test("tools are also looked for in the Homebrew directories when PATH lacks them", () => {
    const box = new Sandbox();
    box.tool("mpv", box.extra);

    const withExtra = checkTools({ environ: { PATH: box.bin }, extraDirs: [box.extra] });
    const without = checkTools({ environ: { PATH: box.bin }, extraDirs: [] });

    expect(withExtra[0]?.path).toBe(path.join(box.extra, "mpv"));
    expect(without[0]?.path).toBeNull();
    expect(HOMEBREW_BIN_DIRS).toEqual(["/opt/homebrew/bin", "/usr/local/bin"]);
  });

  test("an empty or missing PATH still works", () => {
    expect(checkTools({ environ: {}, extraDirs: [] }).map((tool) => tool.path)).toEqual([null, null, null]);
  });
});

describe("ISC-42: with every tool found, setup exits 0 without running brew", () => {
  test("brew is present and is never called", async () => {
    const box = new Sandbox();
    allTools(box);
    box.brew();

    const { code, stdout, stderr } = await box.run(["setup"]);

    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toContain("Everything is installed.");
    expect(box.brewCalls).toEqual([]);
  });

  test("with --yes, in a terminal, and with no brew at all it is still a clean 0", async () => {
    const box = new Sandbox();
    allTools(box);

    expect((await box.run(["setup", "--yes"])).code).toBe(0);
    expect((await box.run(["setup"], { tty: true })).code).toBe(0);
  });

  test("setup creates no data or cache directory", async () => {
    const box = new Sandbox();
    allTools(box);
    await box.run(["setup"]);

    expect(existsSync(path.join(box.root, "never"))).toBe(false);
  });
});

describe("ISC-43: --yes runs one brew install naming exactly the missing formulae", () => {
  test("two missing: one call, those two, in the order mpv, yt-dlp, fzf", async () => {
    const box = new Sandbox();
    box.tool("yt-dlp");
    box.brew();

    const { code, stdout } = await box.run(["setup", "--yes"]);

    expect(box.brewCalls).toEqual(["install mpv fzf"]);
    expect(code).toBe(0);
    expect(stdout).toContain("Running: brew install mpv fzf");
  });

  test("all three missing: all three formulae", async () => {
    const box = new Sandbox();
    box.brew();

    await box.run(["setup", "--yes"]);

    expect(box.brewCalls).toEqual(["install mpv yt-dlp fzf"]);
  });

  test("it re-checks afterwards and reports each tool found", async () => {
    const box = new Sandbox();
    box.brew();

    const { code, stdout } = await box.run(["setup", "--yes"]);

    expect(code).toBe(0);
    const afterInstall = stdout.slice(stdout.indexOf("Running:"));
    for (const tool of REQUIRED_TOOLS) {
      expect(afterInstall).toContain(`${tool.command}`);
      expect(afterInstall).toContain(`found    ${path.join(box.bin, tool.command)}`);
    }
    expect(stdout.trimEnd().endsWith("Everything is installed.")).toBe(true);
  });

  test("brew is found in a Homebrew directory off PATH, and installs from there", async () => {
    const box = new Sandbox();
    box.brew({ directory: box.extra });

    const { code } = await box.run(["setup", "--yes"], { extraDirs: [box.extra] });

    expect(code).toBe(0);
    expect(box.brewCalls).toEqual(["install mpv yt-dlp fzf"]);
  });

  test("brew runs as an argument array with the terminal inherited, never through a shell", async () => {
    const box = new Sandbox();
    box.brew();
    const calls: Array<{ brew: string; args: readonly string[] }> = [];

    await box.run(["setup", "--yes"], {
      runBrew: async (brew, args) => {
        calls.push({ brew, args });
        return { status: 0, signal: null };
      },
    });

    expect(calls).toEqual([{ brew: path.join(box.bin, "brew"), args: ["install", "mpv", "yt-dlp", "fzf"] }]);
  });

  test("a failing brew exits 5 and its exit status is in the message", async () => {
    const box = new Sandbox();
    box.brew({ status: 3 });

    const { code, stderr } = await box.run(["setup", "--yes"]);

    expect(code).toBe(ExitCode.OPERATION_FAILED);
    expect(stderr).toContain("brew install mpv yt-dlp fzf failed");
    expect(stderr).toContain("exited with status 3");
    expect(box.brewCalls.length).toBe(1);
  });

  test("a brew ended by a signal exits 5", async () => {
    const box = new Sandbox();
    box.brew();

    const { code, stderr } = await box.run(["setup", "--yes"], { runBrew: async () => ({ status: null, signal: "SIGTERM" }) });

    expect(code).toBe(5);
    expect(stderr).toContain("ended by SIGTERM");
  });

  test("a brew that cannot be started exits 5", async () => {
    const box = new Sandbox();
    box.brew();

    const { code, stderr } = await box.run(["setup", "--yes"], {
      runBrew: async () => {
        throw new Error("spawn EACCES");
      },
    });

    expect(code).toBe(5);
    expect(stderr).toContain("Could not run brew: spawn EACCES");
  });

  test("a brew that succeeds yet leaves a tool unfindable exits 5 and names it", async () => {
    const box = new Sandbox();
    box.brew({ install: false });

    const { code, stderr, stdout } = await box.run(["setup", "--yes"]);

    expect(code).toBe(5);
    expect(stderr).toContain("mpv, yt-dlp, fzf still cannot be found");
    expect(stdout).toContain("missing");
  });
});

describe("ISC-44: in a terminal without --yes, setup asks before installing", () => {
  test("the question names the missing tools and comes before brew runs", async () => {
    const box = new Sandbox();
    box.tool("yt-dlp");
    box.brew();
    const seenBeforeBrew: string[] = [];
    let answerRead = "";
    const stdout = new TextCollector();
    const stdin = new StringInput("y\n", { isTTY: true });
    const readLine = stdin.readLine.bind(stdin);
    stdin.readLine = async () => {
      answerRead = stdout.text;
      return readLine();
    };

    const code = await main(["setup"], {
      environ: { PATH: box.bin },
      stdin,
      stdout,
      stderr: new TextCollector(),
      serviceFactory: () => {
        throw new Error("no library");
      },
      setup: {
        extraDirs: [],
        runBrew: async (_brew, args) => {
          seenBeforeBrew.push(stdout.text, args.join(" "));
          return { status: 0, signal: null };
        },
      },
    });

    expect(answerRead.endsWith("Install mpv, fzf with Homebrew? [Y/n] ")).toBe(true);
    expect(seenBeforeBrew[0]).toContain("Install mpv, fzf with Homebrew? [Y/n] ");
    expect(seenBeforeBrew[1]).toBe("install mpv fzf");
    // The fake runner installed nothing, so the re-check reports the shortfall.
    expect(code).toBe(5);
  });

  test("yes, y and a bare Enter all install, once", async () => {
    for (const answer of ["y\n", "yes\n", "Y\n", "YES\n", "\n"]) {
      const box = new Sandbox();
      box.brew();

      const { code } = await box.run(["setup"], { input: answer, tty: true });

      expect(code).toBe(0);
      expect(box.brewCalls).toEqual(["install mpv yt-dlp fzf"]);
    }
  });

  test("--no-interactive means no terminal, even when there is one", async () => {
    const box = new Sandbox();
    box.brew();

    const { code, stderr } = await box.run(["--no-interactive", "setup"], { input: "y\n", tty: true });

    expect(code).toBe(5);
    expect(stderr).toContain("brew install mpv yt-dlp fzf");
    expect(box.brewCalls).toEqual([]);
  });

  test("with --yes there is no question", async () => {
    const box = new Sandbox();
    box.brew();

    const { stdout } = await box.run(["setup", "--yes"], { input: "", tty: true });

    expect(stdout).not.toContain("[Y/n]");
  });
});

describe("ISC-45: answering no installs nothing", () => {
  test("n, no, anything else and end of input", async () => {
    for (const answer of ["n\n", "no\n", "N\n", "nope\n", "maybe\n"]) {
      const box = new Sandbox();
      box.brew();

      const { code, stdout } = await box.run(["setup"], { input: answer, tty: true });

      expect(box.brewCalls).toEqual([]);
      expect(code).toBe(0);
      expect(stdout).toContain("Nothing installed. To install them yourself: brew install mpv yt-dlp fzf");
    }
  });

  test("end of input at the question is a no, never a silent install", async () => {
    const box = new Sandbox();
    box.brew();

    const { code } = await box.run(["setup"], { input: "", tty: true });

    expect(code).toBe(0);
    expect(box.brewCalls).toEqual([]);
  });
});

describe("ISC-46: without a terminal or --yes, setup reports the command and exits 5", () => {
  test("it prints the brew command for exactly the missing tools and installs nothing", async () => {
    const box = new Sandbox();
    box.tool("mpv");
    box.brew();

    const { code, stdout, stderr } = await box.run(["setup"]);

    expect(code).toBe(ExitCode.OPERATION_FAILED);
    expect(stderr).toContain("brew install yt-dlp fzf");
    expect(stderr).toContain("tjradio setup --yes");
    expect(stdout).toContain("yt-dlp  missing");
    expect(box.brewCalls).toEqual([]);
  });

  test("the command text matches what --yes would run", () => {
    const missing = checkTools({ environ: {}, extraDirs: [] });
    expect(brewCommand(missing)).toBe("brew install mpv yt-dlp fzf");
  });
});

describe("ISC-47: with Homebrew absent, setup exits 5 pointing at its install page", () => {
  test("the URL is printed and nothing is run, with or without --yes", async () => {
    for (const argv of [["setup"], ["setup", "--yes"]]) {
      const box = new Sandbox();
      box.tool("mpv");
      let ran = false;

      const { code, stderr } = await box.run(argv, {
        tty: true,
        runBrew: async () => {
          ran = true;
          return { status: 0, signal: null };
        },
      });

      expect(code).toBe(5);
      expect(stderr).toContain("https://brew.sh");
      expect(stderr).toContain("yt-dlp, fzf");
      expect(ran).toBe(false);
    }
  });

  test("a tool that is found never mentions Homebrew at all", async () => {
    const box = new Sandbox();
    allTools(box);

    const { stdout, stderr } = await box.run(["setup"]);

    expect(`${stdout}${stderr}`).not.toContain("brew");
  });
});

describe("ISC-48: the menu offers setup before it opens", () => {
  const station = (box: Sandbox) => {
    const paths = AppPaths.forTest(path.join(box.root, "lib"));
    return new RadioService(paths);
  };

  const openMenu = async (
    box: Sandbox,
    options: { input: string; tty?: boolean; runBrew?: BrewRunner },
  ): Promise<{ code: number; stdout: string; stderr: string; picker: ScriptedPicker; events: string[] }> => {
    const stdout = new TextCollector();
    const stderr = new TextCollector();
    const events: string[] = [];
    const picker = new ScriptedPicker(["Quit"]);
    const originalSelect = picker.select.bind(picker);
    picker.select = async (...args) => {
      events.push(`menu opened after: ${JSON.stringify(stdout.text)}`);
      return originalSelect(...args);
    };
    const code = await main([], {
      environ: { PATH: box.bin },
      stdin: new StringInput(options.input, { isTTY: options.tty ?? true }),
      stdout,
      stderr,
      serviceFactory: () => station(box),
      pickerFactory: () => picker,
      setup: {
        extraDirs: [],
        runBrew: async (brew, args) => {
          events.push(`brew ${args.join(" ")}`);
          return (options.runBrew ?? runBrewInTerminal)(brew, args);
        },
      },
    });
    return { code, stdout: stdout.text, stderr: stderr.text, picker, events };
  };

  test("with a tool missing, a terminal gets the question first, then the menu after the install", async () => {
    const box = new Sandbox();
    box.tool("yt-dlp");
    box.tool("fzf");
    box.brew();

    const { code, stdout, events, picker } = await openMenu(box, { input: "y\n" });

    expect(code).toBe(0);
    expect(stdout).toContain("Missing required tools: mpv.");
    expect(stdout).toContain("Install mpv with Homebrew? [Y/n] ");
    expect(events[0]).toBe("brew install mpv");
    expect(events[1]).toContain("menu opened after");
    expect(events.length).toBe(2);
    expect(picker.prompts).toEqual(["Radio> "]);
    expect(box.brewCalls).toEqual(["install mpv"]);
    expect(stdout).toContain("Installed. Opening the radio.");
  });

  test("declining keeps today's behaviour: no install, and the menu opens as it always did", async () => {
    const box = new Sandbox();
    box.tool("yt-dlp");
    box.brew();

    const { code, events, picker } = await openMenu(box, { input: "n\n" });

    expect(code).toBe(0);
    expect(box.brewCalls).toEqual([]);
    expect(events.length).toBe(1);
    expect(events[0]).toContain("menu opened after");
    expect(picker.prompts.length).toBe(1);
  });

  test("a failed install ends the session with brew's status in the error, without opening the menu", async () => {
    const box = new Sandbox();
    box.brew({ status: 7 });

    const { code, stderr, picker } = await openMenu(box, { input: "y\n" });

    expect(code).toBe(5);
    expect(stderr).toContain("exited with status 7");
    expect(picker.prompts).toEqual([]);
  });

  test("nothing missing: no question, no brew", async () => {
    const box = new Sandbox();
    allTools(box);
    box.brew();

    const { code, stdout } = await openMenu(box, { input: "" });

    expect(code).toBe(0);
    expect(stdout).not.toContain("Homebrew");
    expect(box.brewCalls).toEqual([]);
  });

  test("a missing tool and no Homebrew: the menu opens with no offer", async () => {
    const box = new Sandbox();
    box.tool("mpv");

    const { stdout, picker } = await openMenu(box, { input: "" });

    expect(stdout).not.toContain("Install");
    expect(picker.prompts.length).toBe(1);
  });

  test("without a terminal there is no offer", async () => {
    const box = new Sandbox();
    box.brew();
    const stdout = new TextCollector();

    // No terminal: the menu does not open at all, as before.
    const code = await main([], {
      environ: { PATH: box.bin },
      stdin: new StringInput("y\n", { isTTY: false }),
      stdout,
      stderr: new TextCollector(),
      serviceFactory: () => station(box),
      pickerFactory: () => new ScriptedPicker([]),
      setup: { extraDirs: [] },
    });

    expect(code).toBe(2);
    expect(stdout.text).toBe("");
    expect(box.brewCalls).toEqual([]);
  });

  test("a command with a query never offers, only the bare menu does", async () => {
    const box = new Sandbox();
    box.brew();
    const stdout = new TextCollector();
    const stderr = new TextCollector();

    await main(["list"], {
      environ: { PATH: box.bin },
      stdin: new StringInput("y\n", { isTTY: true }),
      stdout,
      stderr,
      serviceFactory: () => station(box),
      pickerFactory: () => new ScriptedPicker([]),
      setup: { extraDirs: [] },
    });

    expect(stdout.text).not.toContain("Install");
    expect(box.brewCalls).toEqual([]);
  });
});

describe("pathWithHomebrew (ISC-51)", () => {
  test("appends missing Homebrew folders after the existing PATH", () => {
    expect(pathWithHomebrew("/usr/bin:/bin", ["/opt/homebrew/bin", "/usr/local/bin"])).toBe(
      "/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin",
    );
  });
  test("keeps the existing order when a folder is already present", () => {
    expect(pathWithHomebrew("/opt/homebrew/bin:/usr/bin", ["/opt/homebrew/bin", "/usr/local/bin"])).toBe(
      "/opt/homebrew/bin:/usr/bin:/usr/local/bin",
    );
  });
  test("works with an empty PATH", () => {
    expect(pathWithHomebrew(undefined, ["/opt/homebrew/bin"])).toBe("/opt/homebrew/bin");
  });
  test("the CLI entry point applies it before running", async () => {
    const src = await Bun.file(new URL("../src/cli.ts", import.meta.url)).text();
    expect(src).toContain('process.env["PATH"] = pathWithHomebrew(process.env["PATH"], homebrewDirs(process.env));');
  });
  test("TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS overrides the folders, empty turns them off", () => {
    expect(homebrewDirs({})).toEqual(HOMEBREW_BIN_DIRS);
    expect(homebrewDirs({ TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS: "" })).toEqual([]);
    expect(homebrewDirs({ TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS: "/a:/b" })).toEqual(["/a", "/b"]);
  });
});
