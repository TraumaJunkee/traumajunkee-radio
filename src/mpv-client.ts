import net from "node:net";

import { PlayerError } from "./errors.js";

/** The mpv JSON IPC seam: one command per connection, newline-delimited JSON. */
export interface PlayerClient {
  command(command: readonly unknown[]): Promise<unknown>;
}

export class MpvClient implements PlayerClient {
  readonly socketPath: string;
  readonly timeoutMs: number;

  constructor(socketPath: string, options: { timeoutMs?: number } = {}) {
    this.socketPath = socketPath;
    this.timeoutMs = options.timeoutMs ?? 1000;
  }

  command(command: readonly unknown[]): Promise<unknown> {
    const requestId = 1;
    const payload = `${JSON.stringify({ command, request_id: requestId })}\n`;
    return new Promise<unknown>((resolve, reject) => {
      const connection = net.createConnection({ path: this.socketPath });
      let buffer = "";
      let settled = false;
      const finish = (outcome: () => void): void => {
        if (settled) {
          return;
        }
        settled = true;
        connection.destroy();
        outcome();
      };
      const fail = (message: string): void => finish(() => reject(new PlayerError(message)));

      connection.setEncoding("utf8");
      connection.setTimeout(this.timeoutMs);
      connection.once("timeout", () => fail("Could not contact the background player: timed out"));
      connection.once("error", (error) => fail(`Could not contact the background player: ${error.message}`));
      connection.once("close", () =>
        fail("The background player closed before returning a control response"),
      );
      connection.once("connect", () => connection.write(payload));
      connection.on("data", (chunk: string) => {
        buffer += chunk;
        let newline = buffer.indexOf("\n");
        while (newline !== -1 && !settled) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
          if (!line.trim()) {
            continue;
          }
          let decoded: unknown;
          try {
            decoded = JSON.parse(line);
          } catch {
            fail("The background player returned an invalid control response");
            return;
          }
          if (typeof decoded !== "object" || decoded === null || Array.isArray(decoded)) {
            fail("The background player returned an invalid control response");
            return;
          }
          const reply = decoded as Record<string, unknown>;
          if (reply["request_id"] !== requestId) {
            continue;
          }
          if (reply["error"] !== "success") {
            fail(`The background player rejected a control command: ${String(reply["error"] ?? "unknown error")}`);
            return;
          }
          finish(() => resolve(reply["data"] ?? null));
          return;
        }
      });
    });
  }
}
