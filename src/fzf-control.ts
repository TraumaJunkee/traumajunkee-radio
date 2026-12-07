import http from "node:http";

import { MARQUEE_TICK_MS } from "./marquee.js";

/**
 * A file the preview command leaves in the socket directory while the pane has nothing to
 * animate (an action row, or a title that fits). The ticker skips its redraws while it
 * exists, so an idle menu does not start a process four times a second for nothing. If the
 * file can never be written, the redraws simply carry on.
 */
export const PANE_STILL_MARKER = "pane-still";

export interface PostOptions {
  /** Sent as x-api-key when fzf was started with FZF_API_KEY in its environment. */
  apiKey?: string | undefined;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

/** Sends one action (or `+`-joined actions) to fzf's control socket. Resolves false instead of throwing. */
export function postFzfAction(socketPath: string, action: string, options: PostOptions = {}): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const body = Buffer.from(action, "utf8");
    const headers: Record<string, string | number> = {
      "content-length": body.length,
      "content-type": "text/plain; charset=utf-8",
    };
    if (options.apiKey) {
      headers["x-api-key"] = options.apiKey;
    }
    const { signal } = options;
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let finished = false;
    let request: http.ClientRequest | undefined;
    let timer: NodeJS.Timeout | undefined;
    const finish = (ok: boolean): void => {
      if (finished) {
        return;
      }
      finished = true;
      if (timer) {
        clearTimeout(timer);
      }
      signal?.removeEventListener("abort", onAbort);
      resolve(ok);
      // Whatever is still open is dropped, so nothing is left to keep the process alive.
      request?.destroy();
    };
    const onAbort = (): void => finish(false);
    try {
      request = http.request(
        {
          socketPath,
          path: "/",
          method: "POST",
          headers,
          // One connection per request: nothing is left behind.
          agent: false,
        },
        (response) => {
          response.resume();
          response.once("end", () => finish(response.statusCode === 200));
          response.once("error", () => finish(false));
        },
      );
      request.once("error", () => finish(false));
      // The deadline and the abort are enforced here rather than through the request's own
      // options, so they behave the same on every runtime.
      timer = setTimeout(() => finish(false), options.timeoutMs ?? 1000);
      signal?.addEventListener("abort", onAbort, { once: true });
      request.end(body);
    } catch {
      finish(false);
    }
  });
}

export type ActionPoster = (socketPath: string, action: string, options?: PostOptions) => Promise<boolean>;

export interface Ticker {
  /** Stops ticking and abandons any request in flight. Safe to call more than once. */
  stop(): void;
}

/**
 * Asks fzf to redraw its preview pane every `intervalMs`, so the marquee moves. fzf has no
 * timer of its own. A request that is still pending when the next tick is due is skipped,
 * never queued behind. The timer is unref'd: it can never keep the process alive.
 */
export function startPreviewTicker(
  socketPath: string,
  options: {
    intervalMs?: number;
    apiKey?: string | undefined;
    post?: ActionPoster;
    /** Return true to skip this tick. */
    skip?: () => boolean;
  } = {},
): Ticker {
  const post = options.post ?? postFzfAction;
  const controller = new AbortController();
  let pending = false;
  const timer = setInterval(() => {
    if (pending || controller.signal.aborted || options.skip?.() === true) {
      return;
    }
    pending = true;
    void post(socketPath, "refresh-preview", { apiKey: options.apiKey, signal: controller.signal }).finally(() => {
      pending = false;
    });
  }, options.intervalMs ?? MARQUEE_TICK_MS);
  timer.unref();
  return {
    stop(): void {
      clearInterval(timer);
      controller.abort();
    },
  };
}
