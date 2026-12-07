import { mkdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { DependencyError, UnsupportedSourceError, YouTubeError } from "./errors.js";
import { VALID_LIVE_STATUSES, YOUTUBE_ID_RE } from "./models.js";
import { resolveReal } from "./paths.js";
import { findExecutable, runProcess, type RunResult } from "./process.js";

export interface SourceInfo {
  youtubeId: string;
  canonicalUrl: string;
  title: string;
  liveStatus: string;
}

/** The yt-dlp seam. RadioService depends on this shape, and tests swap in a fake. */
export interface YouTubeSource {
  inspect(url: string): Promise<SourceInfo>;
  download(source: SourceInfo, audioDir: string): Promise<string>;
}

export class YouTubeClient implements YouTubeSource {
  readonly executable: string;

  constructor(executable = "yt-dlp") {
    this.executable = executable;
  }

  private resolvedExecutable(): string {
    const resolved = findExecutable(this.executable);
    if (!resolved) {
      throw new DependencyError("yt-dlp is required but was not found. Install it with: brew install yt-dlp");
    }
    return resolved;
  }

  private async run(args: readonly string[]): Promise<RunResult> {
    const command = this.resolvedExecutable();
    let result: RunResult;
    try {
      result = await runProcess(command, args);
    } catch (error) {
      throw new YouTubeError(`Could not run yt-dlp: ${(error as Error).message}`);
    }
    if (result.status !== 0) {
      const detail = result.stderr.trim() || result.stdout.trim() || "unknown yt-dlp failure";
      throw new YouTubeError(`yt-dlp could not process the YouTube source: ${detail}`);
    }
    return result;
  }

  async inspect(url: string): Promise<SourceInfo> {
    const submitted = url.trim();
    if (!submitted) {
      throw new UnsupportedSourceError("A single YouTube video or livestream URL is required");
    }
    const result = await this.run([
      "--dump-single-json",
      "--skip-download",
      "--no-playlist",
      "--no-warnings",
      "--",
      submitted,
    ]);
    let metadata: unknown;
    try {
      metadata = JSON.parse(result.stdout);
    } catch {
      throw new YouTubeError("yt-dlp returned invalid source metadata");
    }
    if (
      typeof metadata !== "object" ||
      metadata === null ||
      Array.isArray(metadata) ||
      (metadata as Record<string, unknown>)["extractor_key"] !== "Youtube"
    ) {
      throw new UnsupportedSourceError("The URL must resolve to a single YouTube video or livestream");
    }
    const fields = metadata as Record<string, unknown>;
    const youtubeId = fields["id"];
    const liveStatus = fields["live_status"];
    let title = fields["title"];
    if (typeof youtubeId !== "string" || !YOUTUBE_ID_RE.test(youtubeId)) {
      throw new UnsupportedSourceError("yt-dlp did not return one valid YouTube video ID");
    }
    if (typeof liveStatus !== "string" || !VALID_LIVE_STATUSES.has(liveStatus)) {
      throw new UnsupportedSourceError("YouTube returned an unsupported or unknown live state");
    }
    if (typeof title !== "string" || !title.trim()) {
      title = youtubeId;
    }
    return {
      youtubeId,
      canonicalUrl: `https://www.youtube.com/watch?v=${youtubeId}`,
      title: (title as string).trim(),
      liveStatus,
    };
  }

  async download(source: SourceInfo, audioDir: string): Promise<string> {
    mkdirSync(audioDir, { recursive: true, mode: 0o700 });
    const commonArguments = [
      "--no-playlist",
      "--format",
      "bestaudio",
      "--no-progress",
      "--paths",
      audioDir,
      "--output",
      "%(id)s.%(ext)s",
      "--print",
      "after_move:filepath",
      "--",
      source.canonicalUrl,
    ];
    let result: RunResult;
    try {
      result = await this.run(commonArguments);
    } catch (error) {
      const diagnostic = (error instanceof YouTubeError ? error.message : "").toLowerCase();
      if (!diagnostic.includes("http error 403") && !diagnostic.includes("403: forbidden")) {
        throw error;
      }
      result = await this.run([
        "--js-runtimes",
        "node",
        "--extractor-args",
        "youtube:player_client=web_embedded",
        ...commonArguments,
      ]);
    }
    const outputLines = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const lastLine = outputLines[outputLines.length - 1];
    if (lastLine === undefined) {
      throw new YouTubeError("yt-dlp completed without reporting an audio file");
    }
    let reported = lastLine === "~" || lastLine.startsWith("~/") ? path.join(os.homedir(), lastLine.slice(1)) : lastLine;
    if (!path.isAbsolute(reported)) {
      reported = path.join(audioDir, reported);
    }
    const resolvedAudioDir = resolveReal(audioDir);
    const resolved = resolveReal(reported);
    if (path.dirname(resolved) !== resolvedAudioDir) {
      throw new YouTubeError("yt-dlp reported a file outside managed audio storage");
    }
    if (!path.basename(resolved).startsWith(`${source.youtubeId}.`)) {
      throw new YouTubeError("yt-dlp reported an unexpected audio filename");
    }
    let isFile = false;
    try {
      isFile = statSync(resolved).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) {
      throw new YouTubeError("yt-dlp did not create the reported audio file");
    }
    return path.basename(resolved);
  }
}
