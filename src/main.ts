import { RadioService } from "./app.js";
import { normalizeArgv, parseArguments, type ParsedArgs } from "./args.js";
import {
  AmbiguousMatchError,
  ConfirmationRequiredError,
  ExitCode,
  TraumajunkeeRadioError,
  UsageError,
} from "./errors.js";
import { AGENT_HELP } from "./help-text.js";
import type { LineInput, Output } from "./io.js";
import { runClickCommand } from "./click.js";
import { runRowsCommand } from "./rows.js";
import { statusToRecord, type PlaybackStatus } from "./models.js";
import { AppPaths } from "./paths.js";
import { offerSetupBeforeMenu, runSetup, type SetupEnvironment } from "./setup.js";
import { FzfPicker, runAdd, runSession, selectStation, type Picker } from "./picker.js";
import { runPreviewCommand } from "./preview.js";
import { pythonJson } from "./python-json.js";
import { operationLock, SCHEMA_VERSION } from "./storage.js";
import { VERSION } from "./version.js";

export interface MainOptions {
  environ?: Readonly<Record<string, string | undefined>>;
  stdin: LineInput;
  stdout: Output;
  stderr: Output;
  serviceFactory?: (paths: AppPaths) => RadioService;
  pickerFactory?: () => Picker;
  /** The command that runs this CLI again, for fzf's info pane. Defaults to node plus the running script. */
  selfCommand?: readonly string[] | null;
  /**
   * Seams for `setup` and the menu's offer to install missing tools: where to look beyond PATH
   * and how to run brew. The menu offers only with the real fzf picker or when this is given.
   */
  setup?: Partial<Pick<SetupEnvironment, "extraDirs" | "runBrew">>;
}

function printStatus(stdout: Output, status: PlaybackStatus): void {
  if (status.state === "stopped") {
    stdout.write("Stopped\n");
  } else if (status.state === "paused") {
    stdout.write(`Paused: ${status.stationName}\n`);
  } else {
    stdout.write(`Playing: ${status.stationName}\n`);
  }
}

async function interactiveValue(label: string, stdin: LineInput, stdout: Output): Promise<string> {
  stdout.write(label);
  const value = (await stdin.readLine()).trim();
  if (!value) {
    throw new UsageError(`A value is required for ${label.replace(/[: ]+$/, "")}`);
  }
  return value;
}

function isYes(answer: string): boolean {
  const folded = answer.toUpperCase().toLowerCase();
  return folded === "y" || folded === "yes";
}

interface Context {
  args: ParsedArgs;
  service: RadioService;
  options: MainOptions;
  interactive: boolean;
  getPicker: () => Picker;
}

async function runCommand(context: Context): Promise<number> {
  const { args, service, options, interactive, getPicker } = context;
  const { stdin, stdout, stderr } = options;

  switch (args.command) {
    case "list": {
      const stations = service.listStations();
      if (args.json) {
        stdout.write(
          `${pythonJson({ schema_version: SCHEMA_VERSION, stations: stations.map((station) => station.toRecord()) })}\n`,
        );
      } else {
        for (const station of stations) {
          stdout.write(`${station.name}\n`);
        }
      }
      return ExitCode.OK;
    }
    case "search": {
      const query = args.query.join(" ");
      const matches = service.search(query, { exact: args.exact });
      if (args.json) {
        stdout.write(
          `${pythonJson({
            schema_version: SCHEMA_VERSION,
            query,
            stations: matches.map((station) => station.toRecord()),
          })}\n`,
        );
      } else {
        for (const station of matches) {
          stdout.write(`${station.name}\n`);
        }
      }
      return ExitCode.OK;
    }
    case "status": {
      const status = await service.status();
      if (args.json) {
        stdout.write(`${pythonJson(statusToRecord(status))}\n`);
      } else {
        printStatus(stdout, status);
      }
      return ExitCode.OK;
    }
    case "play": {
      const result = await service.play(args.query.join(" "), { exact: args.exact });
      stdout.write(`Playing: ${result.station.name}\n`);
      return ExitCode.OK;
    }
    case "add": {
      if (interactive) {
        return runAdd(service, getPicker(), { stdin, stdout }, { url: args.url, name: args.name });
      }
      if (!args.url || !args.name) {
        throw new UsageError("add requires URL and --name when interaction is unavailable");
      }
      const result = await service.add(args.url, args.name);
      stdout.write(`Saved: ${result.station.name}\n`);
      return ExitCode.OK;
    }
    case "rename": {
      if (!args.name && interactive) {
        args.name = await interactiveValue("New station name: ", stdin, stdout);
      }
      if (!args.name) {
        throw new UsageError("rename requires --name when interaction is unavailable");
      }
      const station = await service.rename(args.query.join(" "), args.name, { exact: args.exact });
      stdout.write(`Renamed: ${station.name}\n`);
      return ExitCode.OK;
    }
    case "delete": {
      if (!args.yes) {
        if (!interactive) {
          throw new ConfirmationRequiredError("delete requires --yes when interaction is unavailable");
        }
        const confirmation = await interactiveValue(
          "Delete the matched station and its audio? [y/N]: ",
          stdin,
          stdout,
        );
        if (!isYes(confirmation)) {
          stdout.write("Deletion cancelled.\n");
          return ExitCode.OK;
        }
      }
      const station = await service.delete(args.query.join(" "), { exact: args.exact });
      stdout.write(`Deleted: ${station.name}\n`);
      return ExitCode.OK;
    }
    case "pause":
    case "resume":
    case "restart":
    case "stop": {
      printStatus(stdout, await service[args.command]());
      return ExitCode.OK;
    }
    default:
      break;
  }

  if (!interactive) {
    throw new UsageError("No command supplied. Use list, play QUERY, or --agent-help");
  }
  return runSession(service, getPicker(), { stdin, stdout, stderr });
}

/**
 * The hidden commands the interactive menu's fzf runs on itself. They are not part of the
 * public contract: absent from --help and --agent-help, and recognized only as the very
 * first argument.
 */
async function runHiddenCommand(argv: readonly string[], options: MainOptions): Promise<number | null> {
  const [name, ...rest] = argv;
  const environ = options.environ ?? process.env;
  if (name === "__preview") {
    return runPreviewCommand(rest, environ, options.stdout);
  }
  if (name === "__rows") {
    const makeService = options.serviceFactory ?? ((paths: AppPaths) => new RadioService(paths));
    const service = makeService(AppPaths.fromEnvironment(environ));
    return runRowsCommand(
      {
        listStations: () => service.listStations(),
        statusUnderLock: () => operationLock(service.paths, () => service.status()),
      },
      options.stdout,
    );
  }
  if (name === "__click") {
    const makeService = options.serviceFactory ?? ((paths: AppPaths) => new RadioService(paths));
    const service = makeService(AppPaths.fromEnvironment(environ));
    return runClickCommand(rest, {
      environ,
      selfCommand: options.selfCommand === undefined ? defaultSelfCommand() : options.selfCommand,
      service: {
        listStations: () => service.listStations(),
        statusUnderLock: () => operationLock(service.paths, () => service.status()),
        play: (query, playOptions) => service.play(query, playOptions),
        pause: () => service.pause(),
        resume: () => service.resume(),
      },
    });
  }
  return null;
}

/** The default way fzf re-runs this program: the same node and the same script. */
function defaultSelfCommand(): readonly string[] | null {
  const script = process.argv[1];
  return script ? [process.execPath, script] : null;
}

/** Runs one invocation of the CLI and returns its exit status. */
export async function main(argv: readonly string[], options: MainOptions): Promise<number> {
  const { stdin, stdout, stderr } = options;
  const hidden = await runHiddenCommand(argv, options);
  if (hidden !== null) {
    return hidden;
  }
  const normalized = normalizeArgv(argv);

  if (normalized.includes("--agent-help")) {
    stdout.write(AGENT_HELP);
    return ExitCode.OK;
  }
  if (normalized.includes("--version")) {
    stdout.write(`traumajunkee-radio ${VERSION}\n`);
    return ExitCode.OK;
  }

  const parsed = parseArguments(normalized);
  if (parsed.kind === "exit") {
    stdout.write(parsed.stdout);
    stderr.write(parsed.stderr);
    return parsed.code;
  }
  const args = parsed.args;

  const makeService = options.serviceFactory ?? ((paths: AppPaths) => new RadioService(paths));
  let activePaths: AppPaths | null = null;
  const makePicker =
    options.pickerFactory ??
    ((): Picker => {
      const selfCommand = options.selfCommand === undefined ? defaultSelfCommand() : options.selfCommand;
      return new FzfPicker(
        selfCommand !== null && activePaths !== null
          ? { preview: { selfCommand, cacheDir: activePaths.cacheDir } }
          : {},
      );
    });
  let selectedPicker: Picker | null = null;
  const getPicker = (): Picker => {
    selectedPicker ??= makePicker();
    return selectedPicker;
  };

  let service: RadioService | null = null;
  try {
    const setupEnvironment: SetupEnvironment = {
      environ: options.environ ?? process.env,
      stdin,
      stdout,
      ...options.setup,
    };
    if (args.command === "setup") {
      // Needs no library: nothing here may create the data or cache directories.
      return await runSetup(setupEnvironment, { yes: args.yes, interactive: !args.noInteractive && stdin.isTTY });
    }
    const paths = AppPaths.fromEnvironment(options.environ ?? process.env);
    activePaths = paths;
    service = makeService(paths);
    const interactive = !args.noInteractive && stdin.isTTY;
    if (interactive && args.command === null && (options.pickerFactory === undefined || options.setup !== undefined)) {
      await offerSetupBeforeMenu(setupEnvironment);
    }
    return await runCommand({ args, service, options, interactive, getPicker });
  } catch (error) {
    if (error instanceof AmbiguousMatchError) {
      if (!args.noInteractive && stdin.isTTY && service !== null) {
        return resolveAmbiguityInteractively(error, args, service, options, getPicker);
      }
      for (const station of error.candidates) {
        stdout.write(`${station.name}\n`);
      }
      stderr.write(`Error: ${error.message}\n`);
      return error.exitCode;
    }
    if (error instanceof TraumajunkeeRadioError) {
      stderr.write(`Error: ${error.message}\n`);
      return error.exitCode;
    }
    stderr.write(`Internal error: ${(error as Error).message}\n`);
    return ExitCode.INTERNAL;
  }
}

async function resolveAmbiguityInteractively(
  error: AmbiguousMatchError,
  args: ParsedArgs,
  service: RadioService,
  options: MainOptions,
  getPicker: () => Picker,
): Promise<number> {
  const { stdin, stdout, stderr } = options;
  try {
    const station = await selectStation(error.candidates, getPicker(), { prompt: "Match> " });
    if (station === null) {
      return ExitCode.OK;
    }
    if (args.command === "play") {
      const result = await service.play(station.name, { exact: true });
      stdout.write(`Playing: ${result.station.name}\n`);
    } else if (args.command === "rename") {
      const newName = args.name || (await interactiveValue("New station name: ", stdin, stdout));
      const renamed = await service.rename(station.name, newName, { exact: true });
      stdout.write(`Renamed: ${renamed.name}\n`);
    } else if (args.command === "delete") {
      if (!args.yes) {
        const confirmation = await interactiveValue(`Delete '${station.name}' and its audio? [y/N]: `, stdin, stdout);
        if (!isYes(confirmation)) {
          stdout.write("Deletion cancelled.\n");
          return ExitCode.OK;
        }
      }
      const deleted = await service.delete(station.name, { exact: true });
      stdout.write(`Deleted: ${deleted.name}\n`);
    } else {
      throw error;
    }
    return ExitCode.OK;
  } catch (selectedError) {
    if (selectedError instanceof TraumajunkeeRadioError) {
      stderr.write(`Error: ${selectedError.message}\n`);
      return selectedError.exitCode;
    }
    stderr.write(`Internal error: ${(selectedError as Error).message}\n`);
    return ExitCode.INTERNAL;
  }
}
