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
import { statusToRecord, type PlaybackStatus } from "./models.js";
import { AppPaths } from "./paths.js";
import { FzfPicker, runAdd, runSession, selectStation, type Picker } from "./picker.js";
import { pythonJson } from "./python-json.js";
import { SCHEMA_VERSION } from "./storage.js";
import { VERSION } from "./version.js";

export interface MainOptions {
  environ?: Readonly<Record<string, string | undefined>>;
  stdin: LineInput;
  stdout: Output;
  stderr: Output;
  serviceFactory?: (paths: AppPaths) => RadioService;
  pickerFactory?: () => Picker;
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

/** Runs one invocation of the CLI and returns its exit status. */
export async function main(argv: readonly string[], options: MainOptions): Promise<number> {
  const { stdin, stdout, stderr } = options;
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
  const makePicker = options.pickerFactory ?? (() => new FzfPicker());
  let selectedPicker: Picker | null = null;
  const getPicker = (): Picker => {
    selectedPicker ??= makePicker();
    return selectedPicker;
  };

  let service: RadioService | null = null;
  try {
    const paths = AppPaths.fromEnvironment(options.environ ?? process.env);
    service = makeService(paths);
    const interactive = !args.noInteractive && stdin.isTTY;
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
