import { ValidationError } from "./errors.js";

export const YOUTUBE_ID_RE = /^[0-9A-Za-z_-]{11}$/;
export const VALID_KINDS: ReadonlySet<string> = new Set(["downloaded", "live"]);
export const VALID_LIVE_STATUSES: ReadonlySet<string> = new Set([
  "is_live",
  "is_upcoming",
  "post_live",
  "was_live",
  "not_live",
]);

export type StationKind = "downloaded" | "live";

function pyRepr(value: unknown): string {
  return typeof value === "string" ? `'${value}'` : String(value);
}

export function cleanStationName(name: string): string {
  const cleaned = name.trim();
  if (!cleaned) {
    throw new ValidationError("Station name cannot be empty");
  }
  for (let index = 0; index < cleaned.length; index += 1) {
    const code = cleaned.charCodeAt(index);
    if (code < 32 || code === 127) {
      throw new ValidationError("Station name cannot contain control characters");
    }
  }
  return cleaned;
}

export interface StationRecord {
  youtube_id: string;
  name: string;
  canonical_url: string;
  kind: StationKind;
  live_status: string;
  audio_filename: string | null;
  source_title: string;
  created_at: string;
  updated_at: string;
  last_checked_at: string;
  last_played_at: string | null;
}

const STATION_FIELDS = [
  "youtube_id",
  "name",
  "canonical_url",
  "kind",
  "live_status",
  "audio_filename",
  "source_title",
  "created_at",
  "updated_at",
  "last_checked_at",
  "last_played_at",
] as const;

export interface StationInit {
  youtubeId: string;
  name: string;
  canonicalUrl: string;
  kind: StationKind;
  liveStatus: string;
  audioFilename: string | null;
  sourceTitle: string;
  createdAt: string;
  updatedAt: string;
  lastCheckedAt: string;
  lastPlayedAt?: string | null;
}

/**
 * One saved YouTube video or livestream. Immutable: every change returns a new Station.
 * The constructor is the validation choke point and throws ValidationError on a bad record.
 * Station and Station-shaped values are compared structurally through `toRecord()`.
 */
export class Station {
  readonly youtubeId: string;
  readonly name: string;
  readonly canonicalUrl: string;
  readonly kind: StationKind;
  readonly liveStatus: string;
  readonly audioFilename: string | null;
  readonly sourceTitle: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly lastCheckedAt: string;
  readonly lastPlayedAt: string | null;

  constructor(init: StationInit) {
    if (typeof init.youtubeId !== "string" || !YOUTUBE_ID_RE.test(init.youtubeId)) {
      throw new ValidationError(`Invalid YouTube video ID: ${pyRepr(init.youtubeId)}`);
    }
    if (typeof init.name !== "string") {
      throw new ValidationError("Station name must be a string");
    }
    if (!VALID_KINDS.has(init.kind)) {
      throw new ValidationError(`Invalid station kind: ${pyRepr(init.kind)}`);
    }
    if (!VALID_LIVE_STATUSES.has(init.liveStatus)) {
      throw new ValidationError(`Invalid live status: ${pyRepr(init.liveStatus)}`);
    }
    if (init.kind === "live" && init.audioFilename !== null) {
      throw new ValidationError("Live stations cannot have an audio filename");
    }
    if (init.kind === "downloaded" && !init.audioFilename) {
      throw new ValidationError("Downloaded stations require an audio filename");
    }
    const lastPlayedAt = init.lastPlayedAt ?? null;
    if (lastPlayedAt !== null && typeof lastPlayedAt !== "string") {
      throw new ValidationError("Station last_played_at must be a timestamp string or null");
    }
    for (const [label, value] of [
      ["canonical_url", init.canonicalUrl],
      ["source_title", init.sourceTitle],
      ["created_at", init.createdAt],
      ["updated_at", init.updatedAt],
      ["last_checked_at", init.lastCheckedAt],
    ] as const) {
      if (typeof value !== "string") {
        throw new ValidationError(`Station ${label} must be a string`);
      }
    }
    this.youtubeId = init.youtubeId;
    this.name = cleanStationName(init.name);
    this.canonicalUrl = init.canonicalUrl;
    this.kind = init.kind;
    this.liveStatus = init.liveStatus;
    this.audioFilename = init.audioFilename;
    this.sourceTitle = init.sourceTitle;
    this.createdAt = init.createdAt;
    this.updatedAt = init.updatedAt;
    this.lastCheckedAt = init.lastCheckedAt;
    this.lastPlayedAt = lastPlayedAt;
  }

  static downloaded(args: {
    youtubeId: string;
    name: string;
    canonicalUrl: string;
    audioFilename: string;
    sourceTitle: string;
    now: string;
    liveStatus?: string;
  }): Station {
    return new Station({
      youtubeId: args.youtubeId,
      name: args.name,
      canonicalUrl: args.canonicalUrl,
      kind: "downloaded",
      liveStatus: args.liveStatus ?? "not_live",
      audioFilename: args.audioFilename,
      sourceTitle: args.sourceTitle,
      createdAt: args.now,
      updatedAt: args.now,
      lastCheckedAt: args.now,
    });
  }

  static live(args: {
    youtubeId: string;
    name: string;
    canonicalUrl: string;
    liveStatus: string;
    sourceTitle: string;
    now: string;
  }): Station {
    return new Station({
      youtubeId: args.youtubeId,
      name: args.name,
      canonicalUrl: args.canonicalUrl,
      kind: "live",
      liveStatus: args.liveStatus,
      audioFilename: null,
      sourceTitle: args.sourceTitle,
      createdAt: args.now,
      updatedAt: args.now,
      lastCheckedAt: args.now,
    });
  }

  private with(changes: Partial<StationInit>): Station {
    return new Station({
      youtubeId: this.youtubeId,
      name: this.name,
      canonicalUrl: this.canonicalUrl,
      kind: this.kind,
      liveStatus: this.liveStatus,
      audioFilename: this.audioFilename,
      sourceTitle: this.sourceTitle,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      lastCheckedAt: this.lastCheckedAt,
      lastPlayedAt: this.lastPlayedAt,
      ...changes,
    });
  }

  withName(name: string, now: string): Station {
    return this.with({ name: cleanStationName(name), updatedAt: now });
  }

  withLastPlayed(now: string): Station {
    return this.with({ lastPlayedAt: now });
  }

  withLiveSource(args: { liveStatus: string; sourceTitle: string; now: string }): Station {
    return this.with({
      liveStatus: args.liveStatus,
      sourceTitle: args.sourceTitle,
      updatedAt: args.now,
      lastCheckedAt: args.now,
    });
  }

  asDownloaded(args: {
    audioFilename: string;
    liveStatus: string;
    sourceTitle: string;
    now: string;
  }): Station {
    return this.with({
      kind: "downloaded",
      liveStatus: args.liveStatus,
      audioFilename: args.audioFilename,
      sourceTitle: args.sourceTitle,
      updatedAt: args.now,
      lastCheckedAt: args.now,
    });
  }

  toRecord(): StationRecord {
    return {
      youtube_id: this.youtubeId,
      name: this.name,
      canonical_url: this.canonicalUrl,
      kind: this.kind,
      live_status: this.liveStatus,
      audio_filename: this.audioFilename,
      source_title: this.sourceTitle,
      created_at: this.createdAt,
      updated_at: this.updatedAt,
      last_checked_at: this.lastCheckedAt,
      last_played_at: this.lastPlayedAt,
    };
  }

  static fromRecord(data: unknown): Station {
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new ValidationError("Station record must be an object");
    }
    const record = data as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length !== STATION_FIELDS.length || !STATION_FIELDS.every((field) => field in record)) {
      throw new ValidationError("Station record has missing or unexpected fields");
    }
    return new Station({
      youtubeId: record["youtube_id"] as string,
      name: record["name"] as string,
      canonicalUrl: record["canonical_url"] as string,
      kind: record["kind"] as StationKind,
      liveStatus: record["live_status"] as string,
      audioFilename: record["audio_filename"] as string | null,
      sourceTitle: record["source_title"] as string,
      createdAt: record["created_at"] as string,
      updatedAt: record["updated_at"] as string,
      lastCheckedAt: record["last_checked_at"] as string,
      lastPlayedAt: record["last_played_at"] as string | null,
    });
  }
}

export type RuntimeStateName = "starting" | "playing" | "paused";

export interface RuntimeState {
  youtube_id: string;
  station_name: string;
  kind: StationKind;
  pid: number;
  socket_path: string;
  started_at: string;
  state: RuntimeStateName;
}

const RUNTIME_FIELDS = [
  "youtube_id",
  "station_name",
  "kind",
  "pid",
  "socket_path",
  "started_at",
  "state",
] as const;

/** Parses current.json. The field set is the cross-version contract with Python 0.2.0. */
export function runtimeFromRecord(data: unknown): RuntimeState {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new TypeError("Playback state must be an object");
  }
  const record = data as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== RUNTIME_FIELDS.length || !RUNTIME_FIELDS.every((field) => field in record)) {
    throw new TypeError("Playback state has missing or unexpected fields");
  }
  if (
    typeof record["youtube_id"] !== "string" ||
    typeof record["station_name"] !== "string" ||
    (record["kind"] !== "downloaded" && record["kind"] !== "live") ||
    typeof record["pid"] !== "number" ||
    !Number.isInteger(record["pid"]) ||
    typeof record["socket_path"] !== "string" ||
    typeof record["started_at"] !== "string" ||
    (record["state"] !== "starting" && record["state"] !== "playing" && record["state"] !== "paused")
  ) {
    throw new TypeError("Playback state has invalid field values");
  }
  return {
    youtube_id: record["youtube_id"],
    station_name: record["station_name"],
    kind: record["kind"],
    pid: record["pid"],
    socket_path: record["socket_path"],
    started_at: record["started_at"],
    state: record["state"],
  };
}

export type PlaybackStateName = "stopped" | "starting" | "playing" | "paused";

export interface PlaybackStatus {
  readonly state: PlaybackStateName;
  readonly youtubeId: string | null;
  readonly stationName: string | null;
  readonly kind: StationKind | null;
  readonly paused: boolean;
  readonly startedAt: string | null;
}

export function stoppedStatus(): PlaybackStatus {
  return {
    state: "stopped",
    youtubeId: null,
    stationName: null,
    kind: null,
    paused: false,
    startedAt: null,
  };
}

export function statusFromRuntime(runtime: RuntimeState, paused: boolean): PlaybackStatus {
  return {
    state: paused ? "paused" : runtime.state === "starting" ? "starting" : "playing",
    youtubeId: runtime.youtube_id,
    stationName: runtime.station_name,
    kind: runtime.kind,
    paused,
    startedAt: runtime.started_at,
  };
}

export function statusToRecord(status: PlaybackStatus): Record<string, unknown> {
  const station =
    status.youtubeId !== null
      ? { youtube_id: status.youtubeId, name: status.stationName, kind: status.kind }
      : null;
  return {
    state: status.state,
    station,
    paused: status.paused,
    started_at: status.startedAt,
  };
}
