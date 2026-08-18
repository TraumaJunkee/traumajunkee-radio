from __future__ import annotations

import json
import os
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence

from .errors import DependencyError, UnsupportedSourceError, YouTubeError
from .models import VALID_LIVE_STATUSES, YOUTUBE_ID_RE


@dataclass(frozen=True, slots=True)
class SourceInfo:
    youtube_id: str
    canonical_url: str
    title: str
    live_status: str


class YouTubeClient:
    def __init__(self, executable: str = "yt-dlp"):
        self.executable = executable

    def _resolved_executable(self) -> str:
        if os.sep in self.executable:
            candidate = Path(self.executable)
            if candidate.is_file() and os.access(candidate, os.X_OK):
                return str(candidate)
            resolved = None
        else:
            resolved = shutil.which(self.executable)
        if not resolved:
            raise DependencyError(
                "yt-dlp is required but was not found. Install it with: brew install yt-dlp"
            )
        return resolved

    def _run(self, arguments: Sequence[str]) -> subprocess.CompletedProcess[str]:
        command = [self._resolved_executable(), *arguments]
        try:
            result = subprocess.run(
                command,
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
        except OSError as error:
            raise YouTubeError(f"Could not run yt-dlp: {error}") from error
        if result.returncode != 0:
            detail = result.stderr.strip() or result.stdout.strip() or "unknown yt-dlp failure"
            raise YouTubeError(f"yt-dlp could not process the YouTube source: {detail}")
        return result

    def inspect(self, url: str) -> SourceInfo:
        submitted = url.strip()
        if not submitted:
            raise UnsupportedSourceError("A single YouTube video or livestream URL is required")
        result = self._run(
            [
                "--dump-single-json",
                "--skip-download",
                "--no-playlist",
                "--no-warnings",
                "--",
                submitted,
            ]
        )
        try:
            metadata = json.loads(result.stdout)
        except json.JSONDecodeError as error:
            raise YouTubeError("yt-dlp returned invalid source metadata") from error
        if not isinstance(metadata, dict) or metadata.get("extractor_key") != "Youtube":
            raise UnsupportedSourceError(
                "The URL must resolve to a single YouTube video or livestream"
            )
        youtube_id = metadata.get("id")
        live_status = metadata.get("live_status")
        title = metadata.get("title")
        if not isinstance(youtube_id, str) or not YOUTUBE_ID_RE.fullmatch(youtube_id):
            raise UnsupportedSourceError("yt-dlp did not return one valid YouTube video ID")
        if live_status not in VALID_LIVE_STATUSES:
            raise UnsupportedSourceError("YouTube returned an unsupported or unknown live state")
        if not isinstance(title, str) or not title.strip():
            title = youtube_id
        return SourceInfo(
            youtube_id=youtube_id,
            canonical_url=f"https://www.youtube.com/watch?v={youtube_id}",
            title=title.strip(),
            live_status=live_status,
        )

    def download(self, source: SourceInfo, audio_dir: Path) -> str:
        audio_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        common_arguments = [
            "--no-playlist",
            "--format",
            "bestaudio",
            "--no-progress",
            "--paths",
            str(audio_dir),
            "--output",
            "%(id)s.%(ext)s",
            "--print",
            "after_move:filepath",
            "--",
            source.canonical_url,
        ]
        try:
            result = self._run(common_arguments)
        except YouTubeError as error:
            diagnostic = str(error).casefold()
            if "http error 403" not in diagnostic and "403: forbidden" not in diagnostic:
                raise
            result = self._run(
                [
                    "--js-runtimes",
                    "node",
                    "--extractor-args",
                    "youtube:player_client=web_embedded",
                    *common_arguments,
                ]
            )
        output_lines = [line.strip() for line in result.stdout.splitlines() if line.strip()]
        if not output_lines:
            raise YouTubeError("yt-dlp completed without reporting an audio file")
        reported = Path(output_lines[-1]).expanduser()
        if not reported.is_absolute():
            reported = audio_dir / reported
        resolved_audio_dir = audio_dir.resolve()
        resolved = reported.resolve()
        if resolved.parent != resolved_audio_dir:
            raise YouTubeError("yt-dlp reported a file outside managed audio storage")
        if not resolved.name.startswith(f"{source.youtube_id}."):
            raise YouTubeError("yt-dlp reported an unexpected audio filename")
        if not resolved.is_file():
            raise YouTubeError("yt-dlp did not create the reported audio file")
        return resolved.name
