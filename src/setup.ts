import { spawn } from "node:child_process";
import path from "node:path";

import { DependencyError } from "./errors.js";
import type { LineInput, Output } from "./io.js";
import { findExecutable } from "./process.js";

/** A command-line tool this program cannot run without, and the Homebrew formula that provides it. */
export interface RequiredTool {
  command: string;
  formula: string;
}

export const REQUIRED_TOOLS: readonly RequiredTool[] = [
  { command: "mpv", formula: "mpv" },
  { command: "yt-dlp", formula: "yt-dlp" },
  { command: "fzf", formula: "fzf" },
];

/**
 * Where Homebrew puts its binaries on Apple silicon and on Intel. A shell started from a GUI
 * app, or an npm-global one, often has neither on PATH even though Homebrew is installed.
 */
export const HOMEBREW_BIN_DIRS: readonly string[] = ["/opt/homebrew/bin", "/usr/local/bin"];

/** Homebrew bin folders to search: TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS (colon-separated, empty turns the search off) or the defaults. */
export function homebrewDirs(environ: Record<string, string | undefined>): readonly string[] {
  const override = environ["TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS"];
  return override === undefined ? HOMEBREW_BIN_DIRS : override.split(path.delimiter).filter(Boolean);
}

export const HOMEBREW_URL = "https://brew.sh";

/** Runs brew with the terminal attached. Resolves with the exit status (null if a signal ended it). */
export type BrewRunner = (brew: string, args: readonly string[]) => Promise<{ status: number | null; signal: string | null }>;

export const runBrewInTerminal: BrewRunner = (brew, args) =>
  new Promise((resolve, reject) => {
    // An argument array and no shell; brew gets the terminal so the user sees its progress.
    const child = spawn(brew, [...args], { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (status, signal) => resolve({ status, signal }));
  });

export interface SetupEnvironment {
  environ: Readonly<Record<string, string | undefined>>;
  stdin: LineInput;
  stdout: Output;
  /** Extra places to look after PATH. Defaults to the Homebrew bin directories. */
  extraDirs?: readonly string[];
  runBrew?: BrewRunner;
}

export interface ToolStatus extends RequiredTool {
  /** Where it was found, or null when it is missing. */
  path: string | null;
}

function searchPath(environ: SetupEnvironment["environ"], extraDirs: readonly string[]): string {
  return [environ["PATH"] ?? "", ...extraDirs].filter(Boolean).join(path.delimiter);
}

export function checkTools(env: Pick<SetupEnvironment, "environ" | "extraDirs">): ToolStatus[] {
  const where = searchPath(env.environ, env.extraDirs ?? homebrewDirs(env.environ));
  return REQUIRED_TOOLS.map((tool) => ({ ...tool, path: findExecutable(tool.command, where) }));
}

export function findBrew(env: Pick<SetupEnvironment, "environ" | "extraDirs">): string | null {
  return findExecutable("brew", searchPath(env.environ, env.extraDirs ?? homebrewDirs(env.environ)));
}

export const missingTools = (statuses: readonly ToolStatus[]): ToolStatus[] => statuses.filter((tool) => tool.path === null);

/** The exact command that would install what is missing, as text for a person to copy. */
export function brewCommand(missing: readonly ToolStatus[]): string {
  return `brew install ${missing.map((tool) => tool.formula).join(" ")}`;
}

export function reportTools(statuses: readonly ToolStatus[], stdout: Output): void {
  const width = Math.max(...statuses.map((tool) => tool.command.length));
  for (const tool of statuses) {
    stdout.write(`${tool.command.padEnd(width)}  ${tool.path === null ? "missing" : `found    ${tool.path}`}\n`);
  }
}

async function confirmDefaultYes(question: string, env: SetupEnvironment): Promise<boolean> {
  env.stdout.write(question);
  const line = await env.stdin.readLine();
  if (line === "") {
    return false;
  }
  const answer = line.trim().toLowerCase();
  return answer === "" || answer === "y" || answer === "yes";
}

/** Runs one `brew install` for the missing formulae and throws if brew fails. */
async function install(brew: string, missing: readonly ToolStatus[], env: SetupEnvironment): Promise<void> {
  const formulae = missing.map((tool) => tool.formula);
  env.stdout.write(`Running: ${brewCommand(missing)}\n`);
  let result;
  try {
    result = await (env.runBrew ?? runBrewInTerminal)(brew, ["install", ...formulae]);
  } catch (error) {
    throw new DependencyError(`Could not run brew: ${(error as Error).message}`);
  }
  if (result.status !== 0) {
    const how = result.status === null ? `was ended by ${result.signal ?? "a signal"}` : `exited with status ${result.status}`;
    throw new DependencyError(`${brewCommand(missing)} failed: brew ${how}`);
  }
}

/**
 * `tjradio setup [--yes]`. Reports each required tool, then installs what is missing with one
 * `brew install`. Never installs Homebrew itself. Returns the exit status; failures throw.
 */
export async function runSetup(env: SetupEnvironment, options: { yes: boolean; interactive: boolean }): Promise<number> {
  const statuses = checkTools(env);
  reportTools(statuses, env.stdout);
  const missing = missingTools(statuses);
  if (missing.length === 0) {
    env.stdout.write("Everything is installed.\n");
    return 0;
  }
  const command = brewCommand(missing);
  const brew = findBrew(env);
  if (brew === null) {
    throw new DependencyError(
      `Homebrew is needed to install ${missing.map((tool) => tool.command).join(", ")} and was not found. Install it from ${HOMEBREW_URL}, then run: tjradio setup`,
    );
  }
  if (!options.yes) {
    if (!options.interactive) {
      throw new DependencyError(`Missing: ${missing.map((tool) => tool.command).join(", ")}. Install with: ${command}  (or run: tjradio setup --yes)`);
    }
    const approved = await confirmDefaultYes(`Install ${missing.map((tool) => tool.command).join(", ")} with Homebrew? [Y/n] `, env);
    if (!approved) {
      env.stdout.write(`Nothing installed. To install them yourself: ${command}\n`);
      return 0;
    }
  }
  await install(brew, missing, env);
  const after = checkTools(env);
  env.stdout.write("\n");
  reportTools(after, env.stdout);
  const stillMissing = missingTools(after);
  if (stillMissing.length > 0) {
    throw new DependencyError(
      `brew finished but ${stillMissing.map((tool) => tool.command).join(", ")} still cannot be found. Check that Homebrew's bin directory is on your PATH.`,
    );
  }
  env.stdout.write("Everything is installed.\n");
  return 0;
}

/**
 * The offer the interactive menu makes before it opens. Returns after an install, or when the
 * user declines, or when there is nothing to offer (Homebrew absent), so the menu then carries
 * on exactly as it always did: with its own error if a tool is still missing.
 */
export async function offerSetupBeforeMenu(env: SetupEnvironment): Promise<void> {
  const missing = missingTools(checkTools(env));
  if (missing.length === 0) {
    return;
  }
  const brew = findBrew(env);
  if (brew === null) {
    return;
  }
  const names = missing.map((tool) => tool.command).join(", ");
  env.stdout.write(`Missing required tools: ${names}.\n`);
  if (!(await confirmDefaultYes(`Install ${names} with Homebrew? [Y/n] `, env))) {
    return;
  }
  await install(brew, missing, env);
  const stillMissing = missingTools(checkTools(env));
  if (stillMissing.length === 0) {
    env.stdout.write("Installed. Opening the radio.\n");
  }
}

/**
 * PATH with Homebrew's bin folders appended when absent, so every tool lookup (and mpv's own
 * lookup of yt-dlp) agrees with what `setup` reports in shells that leave Homebrew off PATH.
 */
export function pathWithHomebrew(current: string | undefined, dirs: readonly string[] = HOMEBREW_BIN_DIRS): string {
  const parts = (current ?? "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) if (!parts.includes(dir)) parts.push(dir);
  return parts.join(path.delimiter);
}
