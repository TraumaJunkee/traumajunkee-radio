from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from .errors import (
    AmbiguousMatchError,
    DuplicateStationError,
    NotFoundError,
    ReplayProcessingError,
    UpcomingStreamError,
    YouTubeError,
)
from .matching import match_stations
from .models import PlaybackStatus, Station, clean_station_name
from .paths import AppPaths
from .player import PlayerController, utc_now
from .storage import StationStore, operation_lock
from .youtube import SourceInfo, YouTubeClient


@dataclass(frozen=True, slots=True)
class AddResult:
    station: Station
    created: bool


@dataclass(frozen=True, slots=True)
class PlayResult:
    station: Station
    status: PlaybackStatus
    downloaded_now: bool


class RadioService:
    def __init__(
        self,
        paths: AppPaths,
        *,
        store: StationStore | None = None,
        youtube: YouTubeClient | None = None,
        player: PlayerController | None = None,
        clock: Callable[[], str] = utc_now,
    ):
        self.paths = paths
        self.store = store or StationStore(paths)
        self.youtube = youtube or YouTubeClient()
        self.player = player or PlayerController(paths)
        self.clock = clock

    def list_stations(self) -> list[Station]:
        return self.store.list()

    def resolve(self, query: str, *, exact: bool = False) -> Station:
        candidates = match_stations(self.store.list(), query, exact=exact)
        if not candidates:
            raise NotFoundError(f"No saved station matches: {query}")
        if len(candidates) > 1:
            raise AmbiguousMatchError(query, candidates)
        return candidates[0]

    def add(self, url: str, name: str) -> AddResult:
        source = self.youtube.inspect(url)
        clean_name = clean_station_name(name)
        with operation_lock(self.paths):
            existing = self.store.find_by_youtube_id(source.youtube_id)
            if existing is not None:
                raise DuplicateStationError(existing)
            now = self.clock()
            if source.live_status in {"not_live", "was_live"}:
                audio_filename = self.youtube.download(source, self.paths.audio_dir)
                station = Station.downloaded(
                    youtube_id=source.youtube_id,
                    name=clean_name,
                    canonical_url=source.canonical_url,
                    audio_filename=audio_filename,
                    source_title=source.title,
                    live_status=source.live_status,
                    now=now,
                )
            else:
                station = Station.live(
                    youtube_id=source.youtube_id,
                    name=clean_name,
                    canonical_url=source.canonical_url,
                    live_status=source.live_status,
                    source_title=source.title,
                    now=now,
                )
            try:
                self.store.add(station)
            except Exception:
                if station.audio_filename:
                    self.paths.resolve_audio(station.audio_filename).unlink(missing_ok=True)
                raise
            return AddResult(station=station, created=True)

    def _prepare_live(self, station: Station) -> tuple[Station, Path | str, bool]:
        source = self.youtube.inspect(station.canonical_url)
        if source.youtube_id != station.youtube_id:
            raise YouTubeError("Saved YouTube source resolved to a different video ID")
        if source.live_status == "is_upcoming":
            raise UpcomingStreamError(f"{station.name} has not started streaming yet")
        if source.live_status == "post_live":
            raise ReplayProcessingError(
                f"{station.name} has ended, but YouTube is still processing the replay"
            )
        now = self.clock()
        if source.live_status in {"not_live", "was_live"}:
            audio_filename = self.youtube.download(source, self.paths.audio_dir)
            updated = station.as_downloaded(
                audio_filename=audio_filename,
                live_status=source.live_status,
                source_title=source.title,
                now=now,
            )
            self.store.replace(updated)
            return updated, self.paths.resolve_audio(audio_filename), True
        updated = station.with_live_source(
            live_status=source.live_status,
            source_title=source.title,
            now=now,
        )
        self.store.replace(updated)
        return updated, updated.canonical_url, False

    def _prepare_downloaded(self, station: Station) -> tuple[Station, Path, bool]:
        assert station.audio_filename is not None
        audio_path = self.paths.resolve_audio(station.audio_filename)
        if audio_path.is_file():
            return station, audio_path, False
        source = self.youtube.inspect(station.canonical_url)
        if source.youtube_id != station.youtube_id:
            raise YouTubeError("Saved YouTube source resolved to a different video ID")
        if source.live_status not in {"not_live", "was_live"}:
            raise YouTubeError("Missing station audio cannot be recovered while its source is live")
        audio_filename = self.youtube.download(source, self.paths.audio_dir)
        updated = station.as_downloaded(
            audio_filename=audio_filename,
            live_status=source.live_status,
            source_title=source.title,
            now=self.clock(),
        )
        self.store.replace(updated)
        return updated, self.paths.resolve_audio(audio_filename), True

    def play(self, query: str, *, exact: bool = False) -> PlayResult:
        with operation_lock(self.paths):
            station = self.resolve(query, exact=exact)
            if station.kind == "live":
                station, media, downloaded_now = self._prepare_live(station)
            else:
                station, media, downloaded_now = self._prepare_downloaded(station)
            self.player.stop()
            status = self.player.start(station, media)
            station = station.with_last_played(now=self.clock())
            self.store.replace(station)
            return PlayResult(
                station=station,
                status=status,
                downloaded_now=downloaded_now,
            )

    def search(self, query: str, *, exact: bool = False) -> list[Station]:
        return match_stations(self.store.list(), query, exact=exact)

    def rename(self, query: str, new_name: str, *, exact: bool = False) -> Station:
        with operation_lock(self.paths):
            station = self.resolve(query, exact=exact)
            updated = station.with_name(new_name, now=self.clock())
            self.store.replace(updated)
            return updated

    def delete(self, query: str, *, exact: bool = False) -> Station:
        with operation_lock(self.paths):
            station = self.resolve(query, exact=exact)
            current = self.player.status()
            if current.youtube_id == station.youtube_id:
                self.player.stop()
            deleted = self.store.delete(station.youtube_id)
            if deleted.audio_filename:
                self.paths.resolve_audio(deleted.audio_filename).unlink(missing_ok=True)
            return deleted

    def status(self) -> PlaybackStatus:
        return self.player.status()

    def pause(self) -> PlaybackStatus:
        return self.player.pause()

    def resume(self) -> PlaybackStatus:
        return self.player.resume()

    def restart(self) -> PlaybackStatus:
        return self.player.restart()

    def stop(self) -> PlaybackStatus:
        return self.player.stop()
