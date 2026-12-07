import { mkdirSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { UnsafePathError } from "./errors.js";

function expandUser(value: string): string {
  if (value === "~") {
    return os.homedir();
  }
  if (value.startsWith("~/")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

/** Resolves symlinks like Python's non-strict Path.resolve: missing tails are kept as written. */
export function resolveReal(target: string): string {
  const absolute = path.resolve(target);
  try {
    return realpathSync(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    const parent = path.dirname(absolute);
    if (parent === absolute) {
      return absolute;
    }
    return path.join(resolveReal(parent), path.basename(absolute));
  }
}

export class AppPaths {
  readonly dataDir: string;
  readonly cacheDir: string;

  constructor(dataDir: string, cacheDir: string) {
    this.dataDir = dataDir;
    this.cacheDir = cacheDir;
  }

  static fromEnvironment(environ: Readonly<Record<string, string | undefined>> = process.env): AppPaths {
    const dataOverride = environ["TRAUMAJUNKEE_RADIO_DATA_DIR"];
    const cacheOverride = environ["TRAUMAJUNKEE_RADIO_CACHE_DIR"];
    const home = os.homedir();
    return new AppPaths(
      dataOverride
        ? expandUser(dataOverride)
        : path.join(home, "Library", "Application Support", "traumajunkee-radio"),
      cacheOverride ? expandUser(cacheOverride) : path.join(home, "Library", "Caches", "traumajunkee-radio"),
    );
  }

  static forTest(root: string): AppPaths {
    return new AppPaths(path.join(root, "data"), path.join(root, "cache"));
  }

  get registry(): string {
    return path.join(this.dataDir, "stations.json");
  }

  get audioDir(): string {
    return path.join(this.dataDir, "audio");
  }

  get mpvDir(): string {
    return path.join(this.dataDir, "mpv");
  }

  get watchLaterDir(): string {
    return path.join(this.mpvDir, "watch_later");
  }

  get runtime(): string {
    return path.join(this.cacheDir, "current.json");
  }

  get socket(): string {
    return path.join(this.cacheDir, "mpv.sock");
  }

  get log(): string {
    return path.join(this.cacheDir, "mpv.log");
  }

  /** Guards registry reads and writes across processes. */
  get lockFile(): string {
    return path.join(this.cacheDir, "registry.lock");
  }

  /** Serializes downloads of one video so two commands never write the same audio file at once. */
  downloadLockFile(youtubeId: string): string {
    return path.join(this.cacheDir, `download-${youtubeId}.lock`);
  }

  ensureDataDirs(): void {
    mkdirSync(this.audioDir, { recursive: true, mode: 0o700 });
    mkdirSync(this.mpvDir, { recursive: true, mode: 0o700 });
  }

  ensureCacheDir(): void {
    mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
  }

  ensurePlaybackDirs(): void {
    this.ensureDataDirs();
    this.ensureCacheDir();
    mkdirSync(this.watchLaterDir, { recursive: true, mode: 0o700 });
  }

  resolveAudio(filename: string): string {
    if (path.isAbsolute(filename) || path.basename(filename) !== filename) {
      throw new UnsafePathError(`Unsafe managed audio filename: ${JSON.stringify(filename)}`);
    }
    const candidate = path.join(this.audioDir, filename);
    if (path.dirname(resolveReal(candidate)) !== resolveReal(this.audioDir)) {
      throw new UnsafePathError(`Audio path leaves managed directory: ${JSON.stringify(filename)}`);
    }
    return candidate;
  }
}
