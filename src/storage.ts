import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

import { ConflictError, StorageError } from "./errors.js";
import { withFileLock } from "./lock.js";
import { runtimeFromRecord, Station, type RuntimeState } from "./models.js";
import type { AppPaths } from "./paths.js";
import { nameKey } from "./text.js";

export const SCHEMA_VERSION = 2;
export const SUPPORTED_SCHEMA_VERSIONS: readonly number[] = [1, 2];

/** Same bytes Python's json.dump(indent=2, ensure_ascii=False) plus a newline wrote. */
export function atomicJsonWrite(target: string, payload: unknown): void {
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeSync(descriptor, `${JSON.stringify(payload, null, 2)}\n`);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    chmodSync(temporary, 0o600);
    renameSync(temporary, target);
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // Already renamed into place.
    }
  }
}

function migrateRecord(record: unknown, version: number): unknown {
  if (version < 2 && typeof record === "object" && record !== null && !Array.isArray(record)) {
    return { ...(record as Record<string, unknown>), last_played_at: null };
  }
  return record;
}

/** Runs `work` holding the registry lock. Reentrant for nested calls. */
export function operationLock<T>(paths: AppPaths, work: () => Promise<T> | T): Promise<T> {
  paths.ensureCacheDir();
  return withFileLock(paths.lockFile, work);
}

export class StationStore {
  readonly paths: AppPaths;

  constructor(paths: AppPaths) {
    this.paths = paths;
  }

  /** Reads the registry. Never writes, so it is safe without the lock. */
  private read(): Station[] {
    if (!existsSync(this.paths.registry)) {
      return [];
    }
    try {
      const payload: unknown = JSON.parse(readFileSync(this.paths.registry, "utf8"));
      const version =
        typeof payload === "object" && payload !== null && !Array.isArray(payload)
          ? (payload as Record<string, unknown>)["schema_version"]
          : undefined;
      if (typeof version !== "number" || !SUPPORTED_SCHEMA_VERSIONS.includes(version)) {
        throw new StorageError("Unsupported station registry schema");
      }
      const records = (payload as Record<string, unknown>)["stations"];
      if (!Array.isArray(records)) {
        throw new StorageError("Station registry does not contain a station list");
      }
      return records.map((record) => Station.fromRecord(migrateRecord(record, version)));
    } catch (error) {
      if (error instanceof StorageError) {
        throw error;
      }
      throw new StorageError(`Could not read station registry: ${(error as Error).message}`);
    }
  }

  private write(stations: readonly Station[]): void {
    this.paths.ensureDataDirs();
    atomicJsonWrite(this.paths.registry, {
      schema_version: SCHEMA_VERSION,
      stations: stations.map((station) => station.toRecord()),
    });
  }

  private static assertAvailable(stations: readonly Station[], candidate: Station, replacing: string | null = null): void {
    for (const station of stations) {
      if (station.youtubeId === replacing) {
        continue;
      }
      if (station.youtubeId === candidate.youtubeId) {
        throw new ConflictError(`YouTube video is already saved as ${station.name}`);
      }
      if (nameKey(station.name) === nameKey(candidate.name)) {
        throw new ConflictError(`Station name is already in use: ${station.name}`);
      }
    }
  }

  list(): Station[] {
    return this.read();
  }

  findByYoutubeId(youtubeId: string): Station | null {
    return this.read().find((item) => item.youtubeId === youtubeId) ?? null;
  }

  add(station: Station): Promise<void> {
    return operationLock(this.paths, () => {
      const stations = this.read();
      StationStore.assertAvailable(stations, station);
      stations.push(station);
      this.write(stations);
    });
  }

  replace(station: Station): Promise<void> {
    return operationLock(this.paths, () => {
      const stations = this.read();
      const index = stations.findIndex((item) => item.youtubeId === station.youtubeId);
      if (index === -1) {
        throw new StorageError(`Cannot replace missing station: ${station.youtubeId}`);
      }
      StationStore.assertAvailable(stations, station, station.youtubeId);
      stations[index] = station;
      this.write(stations);
    });
  }

  delete(youtubeId: string): Promise<Station> {
    return operationLock(this.paths, () => {
      const stations = this.read();
      const index = stations.findIndex((item) => item.youtubeId === youtubeId);
      if (index === -1) {
        throw new StorageError(`Cannot delete missing station: ${youtubeId}`);
      }
      const [deleted] = stations.splice(index, 1) as [Station];
      this.write(stations);
      return deleted;
    });
  }
}

export class RuntimeStore {
  readonly paths: AppPaths;

  constructor(paths: AppPaths) {
    this.paths = paths;
  }

  read(): RuntimeState | null {
    if (!existsSync(this.paths.runtime)) {
      return null;
    }
    try {
      return runtimeFromRecord(JSON.parse(readFileSync(this.paths.runtime, "utf8")));
    } catch (error) {
      throw new StorageError(`Could not read playback state: ${(error as Error).message}`);
    }
  }

  write(state: RuntimeState): void {
    this.paths.ensureCacheDir();
    atomicJsonWrite(this.paths.runtime, state);
  }

  clear(): void {
    try {
      unlinkSync(this.paths.runtime);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }
}
