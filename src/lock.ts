import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { StorageError } from "./errors.js";

/**
 * A cross-process mutex built from plain files, because Node has no flock.
 *
 * The lock is a file that holds the owner's PID and a random token. It is created by
 * writing a private temp file and hard-linking it into place, so the lock either does not
 * exist or exists complete, and link() fails when someone else holds it. A lock whose
 * owner PID is gone is reclaimed at once, and one older than `staleAfterMs` is reclaimed
 * even if its PID is alive (PID reuse). Reclaiming goes through a short-lived guard
 * directory so two waiters cannot both delete a lock the other has just re-created.
 */
export interface LockOptions {
  /** Poll interval while waiting. */
  pollMs?: number;
  /** A lock older than this is stale even when its PID is alive. */
  staleAfterMs?: number;
  /** Give up waiting after this long. Unset waits as long as the holder lives. */
  timeoutMs?: number;
  /** Test seam for PID liveness. */
  isProcessAlive?: (pid: number) => boolean;
}

const DEFAULT_POLL_MS = 20;
const DEFAULT_STALE_AFTER_MS = 120_000;
const GUARD_STALE_AFTER_MS = 10_000;

const heldInThisContext = new AsyncLocalStorage<ReadonlySet<string>>();

export function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

interface LockOwner {
  pid: number;
  token: string;
}

function readOwner(lockPath: string): { owner: LockOwner | null; ageMs: number } | null {
  let text: string;
  let modified: number;
  try {
    text = readFileSync(lockPath, "utf8");
    modified = statSync(lockPath).mtimeMs;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
  const [pidText, token] = text.trim().split(":");
  const pid = Number(pidText);
  const owner = Number.isInteger(pid) && pid > 0 && token ? { pid, token } : null;
  return { owner, ageMs: Date.now() - modified };
}

function tryCreate(lockPath: string, token: string): boolean {
  const temporary = `${lockPath}.${process.pid}.${randomBytes(4).toString("hex")}`;
  writeFileSync(temporary, `${process.pid}:${token}\n`, { flag: "wx", mode: 0o600 });
  try {
    linkSync(temporary, lockPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    unlinkSync(temporary);
  }
}

function reclaimIfStale(lockPath: string, options: Required<Pick<LockOptions, "staleAfterMs" | "isProcessAlive">>): void {
  const guard = `${lockPath}.reclaim`;
  try {
    mkdirSync(guard);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    try {
      if (Date.now() - statSync(guard).mtimeMs > GUARD_STALE_AFTER_MS) {
        rmdirSync(guard);
      }
    } catch {
      // The guard vanished between the two calls, which is fine.
    }
    return;
  }
  try {
    const current = readOwner(lockPath);
    if (current === null) {
      return;
    }
    const ownerGone = current.owner === null ? current.ageMs > 2_000 : !options.isProcessAlive(current.owner.pid);
    if (ownerGone || current.ageMs > options.staleAfterMs) {
      try {
        unlinkSync(lockPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      }
    }
  } finally {
    try {
      rmdirSync(guard);
    } catch {
      // Already removed as stale by another waiter.
    }
  }
}

function release(lockPath: string, token: string): void {
  const current = readOwner(lockPath);
  if (current?.owner?.token === token) {
    try {
      unlinkSync(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}

/**
 * Runs `work` while holding the lock at `lockPath`. Nested calls from inside `work`, or
 * from anything it awaits, reuse the lock instead of waiting on themselves.
 */
export async function withFileLock<T>(lockPath: string, work: () => Promise<T> | T, options: LockOptions = {}): Promise<T> {
  const held = heldInThisContext.getStore();
  const key = path.resolve(lockPath);
  if (held?.has(key)) {
    return work();
  }

  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const staleOptions = {
    staleAfterMs: options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS,
    isProcessAlive: options.isProcessAlive ?? defaultIsProcessAlive,
  };
  mkdirSync(path.dirname(lockPath), { recursive: true, mode: 0o700 });

  const token = randomBytes(8).toString("hex");
  const started = Date.now();
  let attempt = 0;
  while (!tryCreate(lockPath, token)) {
    reclaimIfStale(lockPath, staleOptions);
    if (options.timeoutMs !== undefined && Date.now() - started > options.timeoutMs) {
      throw new StorageError("Timed out waiting for another traumajunkee-radio command to finish");
    }
    attempt += 1;
    await sleep(pollMs + Math.min(attempt, 10) * 3);
  }

  const next = new Set(held ?? []);
  next.add(key);
  try {
    return await heldInThisContext.run(next, async () => work());
  } finally {
    release(lockPath, token);
  }
}
