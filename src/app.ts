import { existsSync, statSync, unlinkSync } from "node:fs";

import {
  AmbiguousMatchError,
  DuplicateStationError,
  NotFoundError,
  ReplayProcessingError,
  UpcomingStreamError,
  YouTubeError,
} from "./errors.js";
import { withFileLock } from "./lock.js";
import { matchStations } from "./matching.js";
import { cleanStationName, Station, type PlaybackStatus } from "./models.js";
import type { AppPaths } from "./paths.js";
import { PlayerController, utcNow, type PlayerControl } from "./player.js";
import { operationLock, StationStore } from "./storage.js";
import { YouTubeClient, type SourceInfo, type YouTubeSource } from "./youtube.js";

export interface AddResult {
  station: Station;
  created: boolean;
}

export interface PlayResult {
  station: Station;
  status: PlaybackStatus;
  downloadedNow: boolean;
}

export interface RadioServiceOptions {
  store?: StationStore;
  youtube?: YouTubeSource;
  player?: PlayerControl;
  clock?: () => string;
}

/** What preparing a play learned about the source, applied to the registry under the lock. */
type Preparation =
  | { kind: "unchanged"; media: string }
  | { kind: "downloaded"; source: SourceInfo; audioFilename: string; media: string }
  | { kind: "live"; source: SourceInfo; media: string };

function isDownloadable(liveStatus: string): boolean {
  return liveStatus === "not_live" || liveStatus === "was_live";
}

/**
 * The only place station lifecycle logic lives. The registry lock is held only around
 * registry reads and writes (plus the player hand-over in play and delete). Talking to
 * YouTube, which can take minutes, always happens outside it, so a rename or a list from
 * another command never waits on a download.
 */
export class RadioService {
  readonly paths: AppPaths;
  private readonly store: StationStore;
  private readonly youtube: YouTubeSource;
  private readonly player: PlayerControl;
  private readonly clock: () => string;

  constructor(paths: AppPaths, options: RadioServiceOptions = {}) {
    this.paths = paths;
    this.store = options.store ?? new StationStore(paths);
    this.youtube = options.youtube ?? new YouTubeClient();
    this.player = options.player ?? new PlayerController(paths);
    this.clock = options.clock ?? utcNow;
  }

  listStations(): Station[] {
    return this.store.list();
  }

  resolve(query: string, options: { exact?: boolean } = {}): Station {
    const candidates = matchStations(this.store.list(), query, options);
    const [only] = candidates;
    if (only === undefined) {
      throw new NotFoundError(`No saved station matches: ${query}`);
    }
    if (candidates.length > 1) {
      throw new AmbiguousMatchError(query, candidates);
    }
    return only;
  }

  /** Downloads one video's audio. Concurrent downloads of the same video take turns. */
  private downloadAudio(source: SourceInfo): Promise<string> {
    this.paths.ensureCacheDir();
    return withFileLock(this.paths.downloadLockFile(source.youtubeId), () =>
      this.youtube.download(source, this.paths.audioDir),
    );
  }

  /** Removes a downloaded file that no saved station refers to. Must run under the registry lock. */
  private discardOrphanAudio(audioFilename: string): void {
    if (this.store.list().some((station) => station.audioFilename === audioFilename)) {
      return;
    }
    try {
      unlinkSync(this.paths.resolveAudio(audioFilename));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
  }

  async add(url: string, name: string): Promise<AddResult> {
    const source = await this.youtube.inspect(url);
    const cleanName = cleanStationName(name);

    const existing = this.store.findByYoutubeId(source.youtubeId);
    if (existing !== null) {
      throw new DuplicateStationError(existing);
    }

    const audioFilename = isDownloadable(source.liveStatus) ? await this.downloadAudio(source) : null;

    return operationLock(this.paths, async () => {
      const raced = this.store.findByYoutubeId(source.youtubeId);
      if (raced !== null) {
        if (audioFilename !== null) {
          this.discardOrphanAudio(audioFilename);
        }
        throw new DuplicateStationError(raced);
      }
      const now = this.clock();
      const station =
        audioFilename !== null
          ? Station.downloaded({
              youtubeId: source.youtubeId,
              name: cleanName,
              canonicalUrl: source.canonicalUrl,
              audioFilename,
              sourceTitle: source.title,
              liveStatus: source.liveStatus,
              now,
            })
          : Station.live({
              youtubeId: source.youtubeId,
              name: cleanName,
              canonicalUrl: source.canonicalUrl,
              liveStatus: source.liveStatus,
              sourceTitle: source.title,
              now,
            });
      try {
        await this.store.add(station);
      } catch (error) {
        if (audioFilename !== null) {
          this.discardOrphanAudio(audioFilename);
        }
        throw error;
      }
      return { station, created: true };
    });
  }

  /** Inspects (and downloads when needed) without touching the registry or holding its lock. */
  private async prepare(station: Station): Promise<Preparation> {
    if (station.kind === "downloaded") {
      const audioPath = this.paths.resolveAudio(station.audioFilename as string);
      if (existsSync(audioPath) && statSync(audioPath).isFile()) {
        return { kind: "unchanged", media: audioPath };
      }
      const source = await this.youtube.inspect(station.canonicalUrl);
      if (source.youtubeId !== station.youtubeId) {
        throw new YouTubeError("Saved YouTube source resolved to a different video ID");
      }
      if (!isDownloadable(source.liveStatus)) {
        throw new YouTubeError("Missing station audio cannot be recovered while its source is live");
      }
      const audioFilename = await this.downloadAudio(source);
      return { kind: "downloaded", source, audioFilename, media: this.paths.resolveAudio(audioFilename) };
    }

    const source = await this.youtube.inspect(station.canonicalUrl);
    if (source.youtubeId !== station.youtubeId) {
      throw new YouTubeError("Saved YouTube source resolved to a different video ID");
    }
    if (source.liveStatus === "is_upcoming") {
      throw new UpcomingStreamError(`${station.name} has not started streaming yet`);
    }
    if (source.liveStatus === "post_live") {
      throw new ReplayProcessingError(`${station.name} has ended, but YouTube is still processing the replay`);
    }
    if (isDownloadable(source.liveStatus)) {
      const audioFilename = await this.downloadAudio(source);
      return { kind: "downloaded", source, audioFilename, media: this.paths.resolveAudio(audioFilename) };
    }
    return { kind: "live", source, media: station.canonicalUrl };
  }

  async play(query: string, options: { exact?: boolean } = {}): Promise<PlayResult> {
    const resolved = this.resolve(query, options);
    const preparation = await this.prepare(resolved);

    return operationLock(this.paths, async () => {
      // The registry may have changed while YouTube was being talked to: use the current record.
      const current = this.store.findByYoutubeId(resolved.youtubeId);
      if (current === null) {
        if (preparation.kind === "downloaded") {
          this.discardOrphanAudio(preparation.audioFilename);
        }
        throw new NotFoundError(`No saved station matches: ${query}`);
      }
      let station = current;
      if (preparation.kind === "downloaded") {
        station = current.asDownloaded({
          audioFilename: preparation.audioFilename,
          liveStatus: preparation.source.liveStatus,
          sourceTitle: preparation.source.title,
          now: this.clock(),
        });
        await this.store.replace(station);
      } else if (preparation.kind === "live") {
        station = current.withLiveSource({
          liveStatus: preparation.source.liveStatus,
          sourceTitle: preparation.source.title,
          now: this.clock(),
        });
        await this.store.replace(station);
      }
      await this.player.stop();
      const status = await this.player.start(station, preparation.media);
      station = station.withLastPlayed(this.clock());
      await this.store.replace(station);
      return { station, status, downloadedNow: preparation.kind === "downloaded" };
    });
  }

  search(query: string, options: { exact?: boolean } = {}): Station[] {
    return matchStations(this.store.list(), query, options);
  }

  rename(query: string, newName: string, options: { exact?: boolean } = {}): Promise<Station> {
    return operationLock(this.paths, async () => {
      const station = this.resolve(query, options);
      const updated = station.withName(newName, this.clock());
      await this.store.replace(updated);
      return updated;
    });
  }

  delete(query: string, options: { exact?: boolean } = {}): Promise<Station> {
    return operationLock(this.paths, async () => {
      const station = this.resolve(query, options);
      const current = await this.player.status();
      if (current.youtubeId === station.youtubeId) {
        await this.player.stop();
      }
      const deleted = await this.store.delete(station.youtubeId);
      if (deleted.audioFilename) {
        try {
          unlinkSync(this.paths.resolveAudio(deleted.audioFilename));
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw error;
          }
        }
      }
      return deleted;
    });
  }

  status(): Promise<PlaybackStatus> {
    return this.player.status();
  }

  pause(): Promise<PlaybackStatus> {
    return this.player.pause();
  }

  resume(): Promise<PlaybackStatus> {
    return this.player.resume();
  }

  restart(): Promise<PlaybackStatus> {
    return this.player.restart();
  }

  stop(): Promise<PlaybackStatus> {
    return this.player.stop();
  }
}
