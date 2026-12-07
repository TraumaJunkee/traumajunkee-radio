import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { ADDED_COMMANDS, COMMANDS } from "../src/args.js";
import { AGENT_HELP, HUMAN_DESCRIPTION } from "../src/help-text.js";
import { StringInput, TextCollector } from "../src/io.js";
import { main } from "../src/main.js";
import { ExitCode } from "../src/errors.js";

const GOLDEN = path.join(import.meta.dir, "fixtures", "golden");

const golden = (id: string): string => readFileSync(path.join(GOLDEN, `${id}.out`), "utf8");

/** The 0.2.0 --help page with the one line for the command added since (setup). */
const SETUP_LINE = "    setup           check for mpv, yt-dlp and fzf and install what is missing\n";
const DELETE_LINE = "    delete          delete a station and its managed audio\n";
const currentHelp = (): string => golden("help").replace(DELETE_LINE, `${DELETE_LINE}${SETUP_LINE}`);

async function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const stdout = new TextCollector();
  const stderr = new TextCollector();
  const code = await main(argv, {
    environ: { TRAUMAJUNKEE_RADIO_DATA_DIR: "/nonexistent/data", TRAUMAJUNKEE_RADIO_CACHE_DIR: "/nonexistent/cache" },
    stdin: new StringInput(""),
    stdout,
    stderr,
    serviceFactory: () => {
      throw new Error("help must not initialize the service");
    },
  });
  return { code, stdout: stdout.text, stderr: stderr.text };
}

describe("ISC-8: --agent-help is identical to Python 0.2.0", () => {
  test("the bytes match the golden file captured from the Python CLI", async () => {
    const { code, stdout, stderr } = await run(["--agent-help"]);

    expect(code).toBe(0);
    expect(stderr).toBe("");
    expect(stdout).toBe(golden("agent-help"));
    expect(Buffer.from(stdout).equals(Buffer.from(golden("agent-help")))).toBe(true);
  });

  test("it is also reachable beside other arguments, as 0.2.0 allowed", async () => {
    expect((await run(["list", "--agent-help"])).stdout).toBe(golden("agent-help"));
    expect((await run(["--no-interactive", "--agent-help"])).stdout).toBe(golden("agent-help"));
  });

  test("the contract text still names the schema, the exit statuses and every command", () => {
    expect(AGENT_HELP).toContain('"schema_version": 2');
    expect(AGENT_HELP).toContain("Exit statuses");
    expect(AGENT_HELP).toContain("Mutating commands");
    for (const command of COMMANDS) {
      expect(AGENT_HELP).toContain(command);
    }
  });
});

describe("ISC-9: --help carries the same commands, accelerators, data paths and exit statuses as 0.2.0", () => {
  test("the bytes match the golden file captured from the Python CLI", async () => {
    const { code, stdout, stderr } = await run(["--help"]);

    expect(code).toBe(0);
    expect(stderr).toBe("");
    // Identical to 0.2.0 apart from the one line that lists setup.
    expect(currentHelp()).not.toBe(golden("help"));
    expect(stdout).toBe(currentHelp());
  });

  test("-h and --help are the same page", async () => {
    expect((await run(["-h"])).stdout).toBe(currentHelp());
    expect((await run(["--h"])).stdout).toBe(currentHelp());
  });

  test("every command is listed with its help line", async () => {
    const { stdout } = await run(["--help"]);

    for (const command of [...COMMANDS, ...ADDED_COMMANDS]) {
      expect(stdout).toMatch(new RegExp(`^    ${command} {2,}\\S`, "m"));
    }
  });

  test("the accelerators, data paths and exit-status table are present", async () => {
    const { stdout } = await run(["--help"]);

    expect(stdout).toContain("ctrl-o   pause or resume");
    expect(stdout).toContain("ctrl-r   start over, for downloaded stations");
    expect(stdout).toContain("ctrl-s   stop");
    expect(stdout).toContain("Data:  ~/Library/Application Support/traumajunkee-radio/");
    expect(stdout).toContain("Cache: ~/Library/Caches/traumajunkee-radio/");
    expect(stdout).toContain("Log:   ~/Library/Caches/traumajunkee-radio/mpv.log");
    expect(stdout).toContain("Exit statuses: 0 success, 1 internal error, 2 usage or unsupported input,");
    expect(stdout).toContain("3 not found, 4 ambiguous query, 5 dependency/source/playback failure,");
    expect(stdout).toContain("6 duplicate or conflict, 7 confirmation required.");
    expect(stdout).toContain("tjradio");
    expect(stdout).toContain("Playback controls sit at the top of the menu whenever something is");
    expect(HUMAN_DESCRIPTION).toContain("Running the command with no arguments opens an interactive radio");
  });

  test("each subcommand's --help matches the golden file", async () => {
    for (const command of COMMANDS) {
      const { code, stdout, stderr } = await run([command, "--help"]);

      expect(code).toBe(0);
      expect(stderr).toBe("");
      expect(stdout).toBe(golden(`help-${command}`));
    }
  });

  test("a bare station word is not mistaken for a help request", async () => {
    const { code } = await run(["--no-interactive"]);
    expect(code).not.toBe(ExitCode.OK);
  });
});

describe("usage errors", () => {
  test("an unknown option exits 2 with the top-level usage on stderr and nothing on stdout", async () => {
    const { code, stdout, stderr } = await run(["list", "--bogus"]);

    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "usage: traumajunkee-radio [-h] [--no-interactive] [--agent-help] [--version]\n" +
        "                          COMMAND ...\n" +
        "traumajunkee-radio: error: unrecognized arguments: --bogus\n",
    );
  });

  test("a missing positional exits 2 with the subcommand usage", async () => {
    const { code, stdout, stderr } = await run(["search"]);

    expect(code).toBe(2);
    expect(stdout).toBe("");
    expect(stderr).toBe(
      "usage: traumajunkee-radio search [-h] [--exact] [--json] QUERY [QUERY ...]\n" +
        "traumajunkee-radio search: error: the following arguments are required: QUERY\n",
    );
  });
});

describe("ISC-36: the hidden commands are not advertised anywhere", () => {
  const surfaces: Array<[string, string[]]> = [
    ["--help", ["--help"]],
    ["-h", ["-h"]],
    ["--agent-help", ["--agent-help"]],
    ...[...COMMANDS, ...ADDED_COMMANDS].map((command): [string, string[]] => [`${command} --help`, [command, "--help"]]),
  ];

  test.each(surfaces)("%s names none of the hidden commands", async (_label, argv) => {
    const { code, stdout, stderr } = await run(argv);

    expect(code).toBe(ExitCode.OK);
    expect(`${stdout}${stderr}`).not.toMatch(/__preview|__click|__rows/);
  });

  test("the command list the parser knows has no hidden entry either", () => {
    expect(COMMANDS.some((command) => command.startsWith("__"))).toBe(false);
    expect(`${HUMAN_DESCRIPTION}${AGENT_HELP}`).not.toMatch(/__preview|__click|__rows/);
  });

  test("an unknown command's error does not list them as choices", async () => {
    const { stderr } = await run(["nonsense"]);
    expect(stderr).not.toMatch(/__preview|__click|__rows/);
  });

  test("a hidden command with no key still exits cleanly instead of falling to the usage error", async () => {
    expect((await run(["__preview"])).code).toBe(ExitCode.OK);
  });
});

describe("ISC-49: --help lists the setup command", () => {
  test("the command list names setup with what it does", async () => {
    const { stdout } = await run(["--help"]);

    expect(stdout).toContain("setup           check for mpv, yt-dlp and fzf and install what is missing");
  });

  test("setup --help documents --yes", async () => {
    const { code, stdout } = await run(["setup", "--help"]);

    expect(code).toBe(0);
    expect(stdout).toContain("usage: traumajunkee-radio setup [-h] [--yes]");
    expect(stdout).toContain("--yes");
  });

  test("the automation contract does not mention it", () => {
    expect(AGENT_HELP).not.toMatch(/\bsetup\b/);
  });
});
