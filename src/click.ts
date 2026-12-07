import { TraumajunkeeRadioError } from "./errors.js";
import { postFzfAction, type ActionPoster } from "./fzf-control.js";
import { sanitizeLine } from "./marquee.js";
import type { PlaybackStatus, Station } from "./models.js";
import { mainMenuHeader, shellQuote } from "./picker.js";

/** The slice of the radio service a right-click needs. */
export interface ClickService {
  listStations(): Station[];
  /** Reads playback state under the registry lock, so it never races a start in progress. */
  statusUnderLock(): Promise<PlaybackStatus>;
  play(query: string, options: { exact: boolean }): Promise<unknown>;
  pause(): Promise<unknown>;
  resume(): Promise<unknown>;
}

export type ClickOutcome = "played" | "paused" | "resumed" | "ignored";

/**
 * What a right-click does. On a station that is not playing it plays it. On the playing
 * station it pauses, or resumes if it was paused. On any other row nothing happens.
 */
export async function applyRightClick(service: ClickService, kind: string, key: string): Promise<ClickOutcome> {
  if (kind !== "station") {
    return "ignored";
  }
  const station = service.listStations().find((candidate) => candidate.youtubeId === key);
  if (station === undefined) {
    return "ignored";
  }
  const current = await service.statusUnderLock();
  if (current.state !== "stopped" && current.youtubeId === station.youtubeId) {
    if (current.paused) {
      await service.resume();
      return "resumed";
    }
    await service.pause();
    return "paused";
  }
  await service.play(station.name, { exact: true });
  return "played";
}

export interface ClickDeps {
  service: ClickService;
  environ: Readonly<Record<string, string | undefined>>;
  post?: ActionPoster;
  /** This program as an argument array. With it, the menu's rows are reloaded after a click. */
  selfCommand?: readonly string[] | null;
}

/** One line of at most 200 characters, safe to show in the header. */
function headerError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return sanitizeLine(message).slice(0, 200);
}

/**
 * The hidden `__click [--accelerators] KIND KEY` command fzf starts on a right-click. It
 * does the action, then tells the running menu to redraw its header and reload its rows,
 * using the control socket fzf exports as FZF_SOCK. Every failure is swallowed into the header: this runs in
 * the background with no terminal to print to.
 */
export async function runClickCommand(args: readonly string[], deps: ClickDeps): Promise<number> {
  const rest = [...args];
  const accelerators = rest[0] === "--accelerators";
  if (accelerators) {
    rest.shift();
  }
  const [kind = "", key = ""] = rest;
  const socket = deps.environ["FZF_SOCK"];
  const post = deps.post ?? postFzfAction;
  let failure: string | null = null;
  try {
    if ((await applyRightClick(deps.service, kind, key)) === "ignored") {
      return 0;
    }
  } catch (error) {
    if (!(error instanceof TraumajunkeeRadioError)) {
      failure = `Internal error: ${headerError(error)}`;
    } else {
      failure = `Error: ${headerError(error)}`;
    }
  }
  if (!socket) {
    return failure === null ? 0 : 1;
  }
  try {
    const playback = await deps.service.statusUnderLock();
    const header = mainMenuHeader(playback, { accelerators });
    const apiKey = deps.environ["FZF_API_KEY"];
    // change-header takes the rest of the body as its text, so a name with ) , or + in it is inert.
    await post(socket, `change-header:${failure === null ? header : `${failure}\n${header}`}`, { apiKey });
    if (deps.selfCommand) {
      // The rows are reloaded by fzf itself, from a fresh run of __rows. The menu was started
      // with --track, so the cursor stays on its row, and a typed query survives a reload.
      await post(socket, `reload-sync:${deps.selfCommand.map(shellQuote).join(" ")} __rows`, { apiKey });
    }
  } catch {
    // The menu may already be closed. Nothing to update.
  }
  return failure === null ? 0 : 1;
}
