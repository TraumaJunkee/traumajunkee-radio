from __future__ import annotations

import fcntl
import json
import os
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

from .errors import ConflictError, StorageError
from .models import RuntimeState, Station
from .paths import AppPaths


SCHEMA_VERSION = 2
SUPPORTED_SCHEMA_VERSIONS = (1, 2)
_LOCKS_GUARD = threading.Lock()
_PROCESS_LOCKS: dict[str, threading.RLock] = {}
_LOCK_STATE = threading.local()


def _atomic_json_write(path: Path, payload: dict[str, object]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{path.name}.",
        suffix=".tmp",
        dir=path.parent,
        text=True,
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2, ensure_ascii=False)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(temporary, 0o600)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _migrate_record(record: Any, version: int) -> Any:
    if version < 2 and isinstance(record, dict):
        return {**record, "last_played_at": None}
    return record


@contextmanager
def operation_lock(paths: AppPaths) -> Iterator[None]:
    key = str(paths.lock_file.resolve())
    with _LOCKS_GUARD:
        process_lock = _PROCESS_LOCKS.setdefault(key, threading.RLock())
    with process_lock:
        held: dict[str, tuple[int, object]] = getattr(_LOCK_STATE, "held", {})
        _LOCK_STATE.held = held
        if key in held:
            depth, handle = held[key]
            held[key] = (depth + 1, handle)
            try:
                yield
            finally:
                new_depth, current_handle = held[key]
                held[key] = (new_depth - 1, current_handle)
            return

        paths.ensure_cache_dir()
        handle = paths.lock_file.open("a+", encoding="utf-8")
        os.chmod(paths.lock_file, 0o600)
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        held[key] = (1, handle)
        try:
            yield
        finally:
            held.pop(key, None)
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
            handle.close()


class StationStore:
    def __init__(self, paths: AppPaths):
        self.paths = paths

    def _read(self) -> list[Station]:
        if not self.paths.registry.exists():
            return []
        try:
            payload: Any = json.loads(self.paths.registry.read_text(encoding="utf-8"))
            version = payload.get("schema_version") if isinstance(payload, dict) else None
            if version not in SUPPORTED_SCHEMA_VERSIONS:
                raise StorageError("Unsupported station registry schema")
            records = payload.get("stations")
            if not isinstance(records, list):
                raise StorageError("Station registry does not contain a station list")
            return [Station.from_dict(_migrate_record(record, version)) for record in records]
        except StorageError:
            raise
        except (OSError, ValueError, TypeError, json.JSONDecodeError) as error:
            raise StorageError(f"Could not read station registry: {error}") from error

    def _write(self, stations: list[Station]) -> None:
        self.paths.ensure_data_dirs()
        _atomic_json_write(
            self.paths.registry,
            {
                "schema_version": SCHEMA_VERSION,
                "stations": [station.to_dict() for station in stations],
            },
        )

    @staticmethod
    def _assert_available(stations: list[Station], candidate: Station, *, replacing: str | None = None) -> None:
        for station in stations:
            if station.youtube_id == replacing:
                continue
            if station.youtube_id == candidate.youtube_id:
                raise ConflictError(f"YouTube video is already saved as {station.name}")
            if station.name.casefold() == candidate.name.casefold():
                raise ConflictError(f"Station name is already in use: {station.name}")

    def list(self) -> list[Station]:
        return self._read()

    def find_by_youtube_id(self, youtube_id: str) -> Station | None:
        return next((item for item in self._read() if item.youtube_id == youtube_id), None)

    def add(self, station: Station) -> None:
        with operation_lock(self.paths):
            stations = self._read()
            self._assert_available(stations, station)
            stations.append(station)
            self._write(stations)

    def replace(self, station: Station) -> None:
        with operation_lock(self.paths):
            stations = self._read()
            index = next(
                (position for position, item in enumerate(stations) if item.youtube_id == station.youtube_id),
                None,
            )
            if index is None:
                raise StorageError(f"Cannot replace missing station: {station.youtube_id}")
            self._assert_available(stations, station, replacing=station.youtube_id)
            stations[index] = station
            self._write(stations)

    def delete(self, youtube_id: str) -> Station:
        with operation_lock(self.paths):
            stations = self._read()
            index = next(
                (position for position, item in enumerate(stations) if item.youtube_id == youtube_id),
                None,
            )
            if index is None:
                raise StorageError(f"Cannot delete missing station: {youtube_id}")
            deleted = stations.pop(index)
            self._write(stations)
            return deleted


class RuntimeStore:
    def __init__(self, paths: AppPaths):
        self.paths = paths

    def read(self) -> RuntimeState | None:
        if not self.paths.runtime.exists():
            return None
        try:
            payload = json.loads(self.paths.runtime.read_text(encoding="utf-8"))
            return RuntimeState.from_dict(payload)
        except (OSError, ValueError, TypeError, json.JSONDecodeError) as error:
            raise StorageError(f"Could not read playback state: {error}") from error

    def write(self, state: RuntimeState) -> None:
        self.paths.ensure_cache_dir()
        _atomic_json_write(self.paths.runtime, state.to_dict())

    def clear(self) -> None:
        self.paths.runtime.unlink(missing_ok=True)
