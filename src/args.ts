import { HUMAN_DESCRIPTION, HUMAN_EPILOG } from "./help-text.js";

/**
 * A small argparse clone. The Python 0.2.0 CLI was built on argparse, and scripts depend on
 * its edge behavior: options anywhere, unique prefixes (--no-int), --name=value, `--` to end
 * options, which tokens become "unrecognized arguments", and exit status 2 with a usage line
 * on stderr. This reproduces that for the fixed set of commands below.
 */

export const COMMANDS = [
  "play",
  "add",
  "list",
  "search",
  "status",
  "pause",
  "resume",
  "restart",
  "stop",
  "rename",
  "delete",
] as const;

/**
 * Commands added after 0.2.0. They appear in --help but not in --agent-help, which stays the
 * 0.2.0 contract byte for byte.
 */
export const ADDED_COMMANDS = ["setup"] as const;

const ALL_COMMANDS = [...COMMANDS, ...ADDED_COMMANDS] as const;

export type CommandName = (typeof ALL_COMMANDS)[number];

export interface ParsedArgs {
  noInteractive: boolean;
  agentHelp: boolean;
  version: boolean;
  command: CommandName | null;
  query: string[];
  exact: boolean;
  json: boolean;
  yes: boolean;
  url: string | null;
  name: string | null;
}

export type ParseResult =
  | { kind: "args"; args: ParsedArgs }
  | { kind: "exit"; code: number; stdout: string; stderr: string };

const PROG = "traumajunkee-radio";

interface OptionSpec {
  flags: readonly string[];
  dest: "noInteractive" | "agentHelp" | "version" | "exact" | "json" | "yes" | "name";
  takesValue: boolean;
}

interface Positional {
  dest: "query" | "url";
  required: boolean;
  metavar: string;
}

interface ParserSpec {
  prog: string;
  usage: string;
  help: string;
  options: readonly OptionSpec[];
  positional: Positional | null;
}

const COMMAND_CHOICES = ALL_COMMANDS.map((name) => `'${name}'`).join(", ");

const TOP_USAGE = `usage: traumajunkee-radio [-h] [--no-interactive] [--agent-help] [--version]
                          COMMAND ...
`;

const TOP_HELP = `${TOP_USAGE}
${HUMAN_DESCRIPTION}
positional arguments:
  COMMAND
    play            find and play a saved station
    add             save one YouTube video or livestream
    list            print saved stations without a picker
    search          find saved stations without playing one
    status          print controlled playback status
    pause           pause controlled playback
    resume          resume controlled playback
    restart         play the controlled station from the beginning
    stop            stop controlled playback
    rename          rename a saved station
    delete          delete a station and its managed audio
    setup           check for mpv, yt-dlp and fzf and install what is missing

options:
  -h, --help        show this help message and exit
  --no-interactive  never open a picker or prompt
  --agent-help      print the stable automation contract and exit
  --version         print the installed version and exit

${HUMAN_EPILOG}`;

const TOP_OPTIONS: readonly OptionSpec[] = [
  { flags: ["--no-interactive"], dest: "noInteractive", takesValue: false },
  { flags: ["--agent-help"], dest: "agentHelp", takesValue: false },
  { flags: ["--version"], dest: "version", takesValue: false },
];

const EXACT: OptionSpec = { flags: ["--exact"], dest: "exact", takesValue: false };
const JSON_FLAG: OptionSpec = { flags: ["--json"], dest: "json", takesValue: false };
const NAME: OptionSpec = { flags: ["--name"], dest: "name", takesValue: true };
const YES: OptionSpec = { flags: ["--yes"], dest: "yes", takesValue: false };

const QUERY: Positional = { dest: "query", required: true, metavar: "QUERY" };

function spec(
  command: CommandName,
  usage: string,
  helpBody: string,
  options: readonly OptionSpec[],
  positional: Positional | null,
): ParserSpec {
  return {
    prog: `${PROG} ${command}`,
    usage: `${usage}\n`,
    help: `${usage}\n\n${helpBody}`,
    options,
    positional,
  };
}

const NO_OPTIONS_HELP = `options:
  -h, --help  show this help message and exit
`;

const COMMAND_SPECS: Record<CommandName, ParserSpec> = {
  play: spec(
    "play",
    "usage: traumajunkee-radio play [-h] [--exact] QUERY [QUERY ...]",
    `positional arguments:
  QUERY

options:
  -h, --help  show this help message and exit
  --exact     require an exact station name
`,
    [EXACT],
    QUERY,
  ),
  add: spec(
    "add",
    "usage: traumajunkee-radio add [-h] [--name NAME] [URL]",
    `positional arguments:
  URL

options:
  -h, --help   show this help message and exit
  --name NAME
`,
    [NAME],
    { dest: "url", required: false, metavar: "URL" },
  ),
  list: spec(
    "list",
    "usage: traumajunkee-radio list [-h] [--json]",
    `options:
  -h, --help  show this help message and exit
  --json      print the complete JSON registry
`,
    [JSON_FLAG],
    null,
  ),
  search: spec(
    "search",
    "usage: traumajunkee-radio search [-h] [--exact] [--json] QUERY [QUERY ...]",
    `positional arguments:
  QUERY

options:
  -h, --help  show this help message and exit
  --exact     require an exact station name
  --json      print the matches as JSON
`,
    [EXACT, JSON_FLAG],
    QUERY,
  ),
  status: spec(
    "status",
    "usage: traumajunkee-radio status [-h] [--json]",
    `options:
  -h, --help  show this help message and exit
  --json      print the status JSON document
`,
    [JSON_FLAG],
    null,
  ),
  pause: spec("pause", "usage: traumajunkee-radio pause [-h]", NO_OPTIONS_HELP, [], null),
  resume: spec("resume", "usage: traumajunkee-radio resume [-h]", NO_OPTIONS_HELP, [], null),
  restart: spec("restart", "usage: traumajunkee-radio restart [-h]", NO_OPTIONS_HELP, [], null),
  stop: spec("stop", "usage: traumajunkee-radio stop [-h]", NO_OPTIONS_HELP, [], null),
  rename: spec(
    "rename",
    `usage: traumajunkee-radio rename [-h] [--name NAME] [--exact]
                                 QUERY [QUERY ...]`,
    `positional arguments:
  QUERY

options:
  -h, --help   show this help message and exit
  --name NAME
  --exact      require an exact station name
`,
    [NAME, EXACT],
    QUERY,
  ),
  setup: spec(
    "setup",
    "usage: traumajunkee-radio setup [-h] [--yes]",
    `options:
  -h, --help  show this help message and exit
  --yes       install missing tools without asking
`,
    [YES],
    null,
  ),
  delete: spec(
    "delete",
    "usage: traumajunkee-radio delete [-h] [--yes] [--exact] QUERY [QUERY ...]",
    `positional arguments:
  QUERY

options:
  -h, --help  show this help message and exit
  --yes       confirm permanent deletion
  --exact     require an exact station name
`,
    [YES, EXACT],
    QUERY,
  ),
};

class ArgExit extends Error {
  constructor(
    readonly code: number,
    readonly stdout: string,
    readonly stderr: string,
  ) {
    super("argument parsing ended");
  }
}

function usageError(usage: string, prog: string, message: string): ArgExit {
  return new ArgExit(2, "", `${usage}${prog}: error: ${message}\n`);
}

const NEGATIVE_NUMBER = /^-\d+$|^-\d*\.\d+$/;

type Token =
  | { type: "A" }
  | { type: "-" }
  | { type: "O"; flag: string | null; explicit: string | null; raw: string };

/** Classifies one argument the way argparse's _parse_optional does. */
function classify(raw: string, knownFlags: readonly string[], usage: string, prog: string): Token {
  if (!raw || !raw.startsWith("-")) {
    return { type: "A" };
  }
  if (knownFlags.includes(raw)) {
    return { type: "O", flag: raw, explicit: null, raw };
  }
  if (raw.length === 1) {
    return { type: "A" };
  }
  const equals = raw.indexOf("=");
  if (equals !== -1) {
    const flag = raw.slice(0, equals);
    if (knownFlags.includes(flag)) {
      return { type: "O", flag, explicit: raw.slice(equals + 1), raw };
    }
  }
  if (raw.startsWith("--")) {
    const prefix = equals === -1 ? raw : raw.slice(0, equals);
    const matches = knownFlags.filter((flag) => flag.startsWith("--") && flag.startsWith(prefix));
    if (matches.length > 1) {
      throw usageError(usage, prog, `ambiguous option: ${prefix} could match ${matches.join(", ")}`);
    }
    const [match] = matches;
    if (match !== undefined) {
      return { type: "O", flag: match, explicit: equals === -1 ? null : raw.slice(equals + 1), raw };
    }
  }
  if (NEGATIVE_NUMBER.test(raw)) {
    return { type: "A" };
  }
  if (raw.includes(" ")) {
    return { type: "A" };
  }
  return { type: "O", flag: null, explicit: null, raw };
}

/** The pattern string argparse builds: A argument, O option, - the first `--`. */
function buildTokens(tokens: readonly string[], knownFlags: readonly string[], usage: string, prog: string): Token[] {
  const result: Token[] = [];
  let afterSeparator = false;
  for (const raw of tokens) {
    if (afterSeparator) {
      result.push({ type: "A" });
    } else if (raw === "--") {
      result.push({ type: "-" });
      afterSeparator = true;
    } else {
      result.push(classify(raw, knownFlags, usage, prog));
    }
  }
  return result;
}

function patternOf(tokens: readonly Token[], from: number): string {
  return tokens
    .slice(from)
    .map((token) => token.type)
    .join("");
}

function withoutFirstSeparator(values: readonly string[]): string[] {
  const index = values.indexOf("--");
  return index === -1 ? [...values] : [...values.slice(0, index), ...values.slice(index + 1)];
}

interface Parsed {
  values: Partial<Record<OptionSpec["dest"], boolean | string>>;
  positional: string[] | null;
  extras: string[];
}

/**
 * Parses `tokens` against one ParserSpec the way argparse's parse_known_args does.
 * `onCommand` is set for the top-level parser, whose one positional is the command and
 * swallows everything after it.
 */
function parseKnown(
  tokens: readonly string[],
  parser: { prog: string; usage: string; help: string; options: readonly OptionSpec[]; positional: Positional | null },
  mode: "top" | "sub",
): Parsed & { rest: string[] | null } {
  const knownFlags = ["-h", "--help", ...parser.options.flatMap((option) => option.flags)];
  const classified = buildTokens(tokens, knownFlags, parser.usage, parser.prog);
  const optionIndexes = classified.flatMap((token, index) => (token.type === "O" ? [index] : []));
  const lastOptionIndex = optionIndexes.length > 0 ? (optionIndexes[optionIndexes.length - 1] as number) : -1;
  const values: Parsed["values"] = {};
  const extras: string[] = [];
  let positional: string[] | null = null;
  let rest: string[] | null = null;
  let positionalDone = false;

  /** consume_positionals: returns the index after what it consumed. */
  const consumePositionals = (start: number): number => {
    const pattern = patternOf(classified, start);
    if (mode === "top") {
      if (rest !== null) {
        return start;
      }
      const match = /^-*A[-AO]*/.exec(pattern);
      if (!match) {
        return start;
      }
      const taken = tokens.slice(start, start + match[0].length);
      rest = taken[0] === "--" ? taken.slice(1) : taken;
      return start + match[0].length;
    }
    const target = parser.positional;
    if (target === null || positionalDone) {
      return start;
    }
    const match = (target.required ? /^-*A[A-]*/ : /^-*A-*/).exec(pattern);
    if (!match) {
      return start;
    }
    positional = withoutFirstSeparator(tokens.slice(start, start + match[0].length));
    positionalDone = true;
    return start + match[0].length;
  };

  /** consume_optional: returns the index after the option and any value. */
  const consumeOptional = (start: number): number => {
    const token = classified[start] as Extract<Token, { type: "O" }>;
    const raw = tokens[start] as string;
    if (token.flag === null) {
      extras.push(raw);
      return start + 1;
    }
    if (token.flag === "-h" || token.flag === "--help") {
      throw new ArgExit(0, parser.help, "");
    }
    const option = parser.options.find((candidate) => candidate.flags.includes(token.flag as string)) as OptionSpec;
    const argumentName = `argument ${option.flags.join("/")}`;
    if (!option.takesValue) {
      if (token.explicit !== null) {
        throw usageError(parser.usage, parser.prog, `${argumentName}: ignored explicit argument '${token.explicit}'`);
      }
      values[option.dest] = true;
      return start + 1;
    }
    if (token.explicit !== null) {
      values[option.dest] = token.explicit;
      return start + 1;
    }
    const following = /^-*A-*/.exec(patternOf(classified, start + 1));
    if (!following) {
      throw usageError(parser.usage, parser.prog, `${argumentName}: expected one argument`);
    }
    const taken = withoutFirstSeparator(tokens.slice(start + 1, start + 1 + following[0].length));
    values[option.dest] = taken[0] as string;
    return start + 1 + following[0].length;
  };

  let start = 0;
  while (start <= lastOptionIndex) {
    const nextOption = optionIndexes.find((index) => index >= start) as number;
    if (start !== nextOption) {
      const end = consumePositionals(start);
      if (end > start) {
        start = end;
        continue;
      }
    }
    if (classified[start]?.type !== "O") {
      extras.push(...tokens.slice(start, nextOption));
      start = nextOption;
    }
    start = consumeOptional(start);
  }
  const stop = consumePositionals(start);
  extras.push(...tokens.slice(stop));

  if (mode === "sub" && parser.positional !== null && positional === null && parser.positional.required) {
    throw usageError(parser.usage, parser.prog, `the following arguments are required: ${parser.positional.metavar}`);
  }
  return { values, positional, extras, rest };
}

function emptyArgs(): ParsedArgs {
  return {
    noInteractive: false,
    agentHelp: false,
    version: false,
    command: null,
    query: [],
    exact: false,
    json: false,
    yes: false,
    url: null,
    name: null,
  };
}

/** Parses the already-normalized argument list. */
export function parseArguments(argv: readonly string[]): ParseResult {
  try {
    const top = parseKnown(
      argv,
      { prog: PROG, usage: TOP_USAGE, help: TOP_HELP, options: TOP_OPTIONS, positional: null },
      "top",
    );
    const args = emptyArgs();
    for (const option of TOP_OPTIONS) {
      if (top.values[option.dest] === true) {
        (args as unknown as Record<string, unknown>)[option.dest] = true;
      }
    }
    const extras = [...top.extras];
    if (top.rest !== null && top.rest.length > 0) {
      const [command, ...commandArguments] = top.rest as [string, ...string[]];
      if (!(ALL_COMMANDS as readonly string[]).includes(command)) {
        throw usageError(
          TOP_USAGE,
          PROG,
          `argument COMMAND: invalid choice: '${command}' (choose from ${COMMAND_CHOICES})`,
        );
      }
      const commandName = command as CommandName;
      const parser = COMMAND_SPECS[commandName];
      const sub = parseKnown(commandArguments, parser, "sub");
      args.command = commandName;
      if (sub.values.exact === true) args.exact = true;
      if (sub.values.json === true) args.json = true;
      if (sub.values.yes === true) args.yes = true;
      if (typeof sub.values.name === "string") args.name = sub.values.name;
      if (sub.positional !== null) {
        if (parser.positional?.dest === "query") {
          args.query = sub.positional;
        } else {
          args.url = sub.positional[0] ?? null;
        }
      }
      extras.push(...sub.extras);
    }
    if (extras.length > 0) {
      throw usageError(TOP_USAGE, PROG, `unrecognized arguments: ${extras.join(" ")}`);
    }
    return { kind: "args", args };
  } catch (error) {
    if (error instanceof ArgExit) {
      return { kind: "exit", code: error.code, stdout: error.stdout, stderr: error.stderr };
    }
    throw error;
  }
}

/** Turns a bare station query into the explicit `play` command, as 0.2.0 did. */
export function normalizeArgv(argv: readonly string[]): string[] {
  const globalOptions = argv.filter((item) => item === "--no-interactive");
  let remaining = argv.filter((item) => item !== "--no-interactive");
  const first = remaining[0];
  if (first !== undefined && !(ALL_COMMANDS as readonly string[]).includes(first) && !first.startsWith("-")) {
    remaining = ["play", ...remaining];
  }
  return [...globalOptions, ...remaining];
}
