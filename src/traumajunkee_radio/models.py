from __future__ import annotations

import re
from dataclasses import dataclass, replace
from typing import Any, Literal, Mapping


YOUTUBE_ID_RE = re.compile(r"^[0-9A-Za-z_-]{11}$")
VALID_KINDS = {"downloaded", "live"}
VALID_LIVE_STATUSES = {"is_live", "is_upcoming", "post_live", "was_live", "not_live"}


def clean_station_name(name: str) -> str:
    cleaned = name.strip()
    if not cleaned:
        raise ValueError("Station name cannot be empty")
    if any(ord(character) < 32 or ord(character) == 127 for character in cleaned):
        raise ValueError("Station name cannot contain control characters")
    return cleaned


@dataclass(frozen=True, slots=True)
class Station:
    youtube_id: str
    name: str
    canonical_url: str
    kind: Literal["downloaded", "live"]
    live_status: str
    audio_filename: str | None
    source_title: str
    created_at: str
    updated_at: str
    last_checked_at: str
    last_played_at: str | None = None

    def __post_init__(self) -> None:
        if not YOUTUBE_ID_RE.fullmatch(self.youtube_id):
            raise ValueError(f"Invalid YouTube video ID: {self.youtube_id!r}")
        object.__setattr__(self, "name", clean_station_name(self.name))
        if self.kind not in VALID_KINDS:
            raise ValueError(f"Invalid station kind: {self.kind!r}")
        if self.live_status not in VALID_LIVE_STATUSES:
            raise ValueError(f"Invalid live status: {self.live_status!r}")
        if self.kind == "live" and self.audio_filename is not None:
            raise ValueError("Live stations cannot have an audio filename")
        if self.kind == "downloaded" and not self.audio_filename:
            raise ValueError("Downloaded stations require an audio filename")
        if self.last_played_at is not None and not isinstance(self.last_played_at, str):
            raise ValueError("Station last_played_at must be a timestamp string or null")

    @classmethod
    def downloaded(
        cls,
        *,
        youtube_id: str,
        name: str,
        canonical_url: str,
        audio_filename: str,
        source_title: str,
        now: str,
        live_status: str = "not_live",
    ) -> Station:
        return cls(
            youtube_id=youtube_id,
            name=name,
            canonical_url=canonical_url,
            kind="downloaded",
            live_status=live_status,
            audio_filename=audio_filename,
            source_title=source_title,
            created_at=now,
            updated_at=now,
            last_checked_at=now,
        )

    @classmethod
    def live(
        cls,
        *,
        youtube_id: str,
        name: str,
        canonical_url: str,
        live_status: str,
        source_title: str,
        now: str,
    ) -> Station:
        return cls(
            youtube_id=youtube_id,
            name=name,
            canonical_url=canonical_url,
            kind="live",
            live_status=live_status,
            audio_filename=None,
            source_title=source_title,
            created_at=now,
            updated_at=now,
            last_checked_at=now,
        )

    def with_name(self, name: str, *, now: str) -> Station:
        return replace(self, name=clean_station_name(name), updated_at=now)

    def with_last_played(self, *, now: str) -> Station:
        return replace(self, last_played_at=now)

    def with_live_source(self, *, live_status: str, source_title: str, now: str) -> Station:
        return replace(
            self,
            live_status=live_status,
            source_title=source_title,
            updated_at=now,
            last_checked_at=now,
        )

    def as_downloaded(
        self,
        *,
        audio_filename: str,
        live_status: str,
        source_title: str,
        now: str,
    ) -> Station:
        return replace(
            self,
            kind="downloaded",
            live_status=live_status,
            audio_filename=audio_filename,
            source_title=source_title,
            updated_at=now,
            last_checked_at=now,
        )

    def to_dict(self) -> dict[str, object]:
        return {
            "youtube_id": self.youtube_id,
            "name": self.name,
            "canonical_url": self.canonical_url,
            "kind": self.kind,
            "live_status": self.live_status,
            "audio_filename": self.audio_filename,
            "source_title": self.source_title,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "last_checked_at": self.last_checked_at,
            "last_played_at": self.last_played_at,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> Station:
        required = {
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
        }
        if set(data) != required:
            raise ValueError("Station record has missing or unexpected fields")
        return cls(**dict(data))


@dataclass(frozen=True, slots=True)
class RuntimeState:
    youtube_id: str
    station_name: str
    kind: Literal["downloaded", "live"]
    pid: int
    socket_path: str
    started_at: str
    state: Literal["starting", "playing", "paused"]

    def to_dict(self) -> dict[str, object]:
        return {
            "youtube_id": self.youtube_id,
            "station_name": self.station_name,
            "kind": self.kind,
            "pid": self.pid,
            "socket_path": self.socket_path,
            "started_at": self.started_at,
            "state": self.state,
        }

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> RuntimeState:
        return cls(**dict(data))


@dataclass(frozen=True, slots=True)
class PlaybackStatus:
    state: Literal["stopped", "starting", "playing", "paused"]
    youtube_id: str | None
    station_name: str | None
    kind: Literal["downloaded", "live"] | None
    paused: bool
    started_at: str | None

    @classmethod
    def stopped(cls) -> PlaybackStatus:
        return cls(
            state="stopped",
            youtube_id=None,
            station_name=None,
            kind=None,
            paused=False,
            started_at=None,
        )

    @classmethod
    def from_runtime(cls, runtime: RuntimeState, *, paused: bool) -> PlaybackStatus:
        return cls(
            state="paused" if paused else runtime.state if runtime.state == "starting" else "playing",
            youtube_id=runtime.youtube_id,
            station_name=runtime.station_name,
            kind=runtime.kind,
            paused=paused,
            started_at=runtime.started_at,
        )

    def to_dict(self) -> dict[str, object]:
        station = None
        if self.youtube_id is not None:
            station = {
                "youtube_id": self.youtube_id,
                "name": self.station_name,
                "kind": self.kind,
            }
        return {
            "state": self.state,
            "station": station,
            "paused": self.paused,
            "started_at": self.started_at,
        }
