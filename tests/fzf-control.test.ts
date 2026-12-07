import { afterEach, describe, expect, test } from "bun:test";
import http from "node:http";
import path from "node:path";

import { postFzfAction, startPreviewTicker } from "../src/fzf-control.js";
import { TempRoots, sleep, waitUntil } from "./helpers.js";

const roots = new TempRoots();
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  roots.cleanup();
});

interface Seen {
  method: string | undefined;
  url: string | undefined;
  body: string;
  headers: http.IncomingHttpHeaders;
}

async function fakeFzf(statusCode = 200, delayMs = 0): Promise<{ socketPath: string; seen: Seen[] }> {
  const socketPath = path.join(roots.make(), "fzf.sock");
  const seen: Seen[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => (body += chunk));
    request.on("end", () => {
      seen.push({ method: request.method, url: request.url, body, headers: request.headers });
      setTimeout(() => {
        response.statusCode = statusCode;
        response.end();
      }, delayMs);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  return { socketPath, seen };
}

describe("postFzfAction", () => {
  test("sends the action as the body of a POST over the unix socket", async () => {
    const { socketPath, seen } = await fakeFzf();

    expect(await postFzfAction(socketPath, "change-header:Now playing: ラジオ\nsecond line")).toBe(true);

    expect(seen.length).toBe(1);
    expect(seen[0]?.method).toBe("POST");
    expect(seen[0]?.body).toBe("change-header:Now playing: ラジオ\nsecond line");
    expect(seen[0]?.headers["content-length"]).toBe(String(Buffer.byteLength("change-header:Now playing: ラジオ\nsecond line")));
    expect(seen[0]?.headers["x-api-key"]).toBeUndefined();
  });

  test("sends the API key fzf was started with, when there is one", async () => {
    const { socketPath, seen } = await fakeFzf();

    await postFzfAction(socketPath, "refresh-preview", { apiKey: "s3cret" });

    expect(seen[0]?.headers["x-api-key"]).toBe("s3cret");
  });

  test("a socket that does not exist resolves false instead of throwing", async () => {
    expect(await postFzfAction(path.join(roots.make(), "nothing.sock"), "refresh-preview")).toBe(false);
  });

  test("a refusal resolves false", async () => {
    const { socketPath } = await fakeFzf(401);
    expect(await postFzfAction(socketPath, "refresh-preview")).toBe(false);
  });

  test("a server that never answers is given up on", async () => {
    const { socketPath } = await fakeFzf(200, 5000);
    const started = Date.now();

    expect(await postFzfAction(socketPath, "refresh-preview", { timeoutMs: 80 })).toBe(false);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test("an aborted request resolves false", async () => {
    const { socketPath } = await fakeFzf(200, 5000);
    const controller = new AbortController();
    const pending = postFzfAction(socketPath, "refresh-preview", { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);

    expect(await pending).toBe(false);
  });
});

describe("startPreviewTicker", () => {
  test("posts refresh-preview on a steady beat until it is stopped", async () => {
    const { socketPath, seen } = await fakeFzf();
    const ticker = startPreviewTicker(socketPath, { intervalMs: 15 });

    await waitUntil(() => seen.length >= 4, 3000, "four ticks");
    ticker.stop();
    const stoppedAt = seen.length;
    await sleep(100);

    expect(new Set(seen.map((request) => request.body))).toEqual(new Set(["refresh-preview"]));
    expect(seen.length).toBe(stoppedAt);
    ticker.stop();
  });

  test("a slow fzf is never sent a second request while one is pending", async () => {
    const calls: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const ticker = startPreviewTicker("/nowhere.sock", {
      intervalMs: 5,
      post: async () => {
        calls.push(Date.now());
        await gate;
        return true;
      },
    });

    await sleep(80);
    expect(calls.length).toBe(1);
    release();
    await waitUntil(() => calls.length >= 2, 1000, "next tick after release");
    ticker.stop();
  });

  test("stopping abandons the request in flight", async () => {
    let signal: AbortSignal | undefined;
    const ticker = startPreviewTicker("/nowhere.sock", {
      intervalMs: 5,
      post: async (_path, _action, options) => {
        signal = options?.signal;
        return new Promise<boolean>(() => undefined);
      },
    });

    await waitUntil(() => signal !== undefined, 1000, "first request");
    ticker.stop();

    expect(signal?.aborted).toBe(true);
  });

  test("skip suppresses a tick without stopping the ticker", async () => {
    let skipping = true;
    const calls: number[] = [];
    const ticker = startPreviewTicker("/nowhere.sock", {
      intervalMs: 5,
      skip: () => skipping,
      post: async () => {
        calls.push(1);
        return true;
      },
    });

    await sleep(50);
    expect(calls.length).toBe(0);
    skipping = false;
    await waitUntil(() => calls.length > 0, 1000, "a tick once not skipping");
    ticker.stop();
  });

  test("its timer cannot keep the process alive", async () => {
    // Run in a child so a leaked ref'd timer would hang it. The child must exit by itself.
    const script = `
      import { startPreviewTicker } from ${JSON.stringify(path.join(import.meta.dir, "..", "src", "fzf-control.ts"))};
      startPreviewTicker("/nowhere.sock", { intervalMs: 10, post: async () => true });
    `;
    const child = Bun.spawn(["bun", "-e", script], { stdout: "ignore", stderr: "ignore" });
    const exited = await Promise.race([child.exited, sleep(4000).then(() => "timeout" as const)]);
    if (exited === "timeout") {
      child.kill();
    }
    expect(exited).toBe(0);
  });
});
