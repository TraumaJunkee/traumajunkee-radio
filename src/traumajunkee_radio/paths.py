from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping

from .errors import UnsafePathError


@dataclass(frozen=True, slots=True)
class AppPaths:
    data_dir: Path
    cache_dir: Path

    @classmethod
    def from_environment(cls, environ: Mapping[str, str] | None = None) -> AppPaths:
        values = os.environ if environ is None else environ
        data_override = values.get("TRAUMAJUNKEE_RADIO_DATA_DIR")
        cache_override = values.get("TRAUMAJUNKEE_RADIO_CACHE_DIR")
        user_home = Path.home()
        return cls(
            data_dir=(
                Path(data_override).expanduser()
                if data_override
                else user_home / "Library" / "Application Support" / "traumajunkee-radio"
            ),
            cache_dir=(
                Path(cache_override).expanduser()
                if cache_override
                else user_home / "Library" / "Caches" / "traumajunkee-radio"
            ),
        )

    @classmethod
    def for_test(cls, root: Path) -> AppPaths:
        return cls(data_dir=root / "data", cache_dir=root / "cache")

    @property
    def registry(self) -> Path:
        return self.data_dir / "stations.json"

    @property
    def audio_dir(self) -> Path:
        return self.data_dir / "audio"

    @property
    def mpv_dir(self) -> Path:
        return self.data_dir / "mpv"

    @property
    def watch_later_dir(self) -> Path:
        return self.mpv_dir / "watch_later"

    @property
    def runtime(self) -> Path:
        return self.cache_dir / "current.json"

    @property
    def socket(self) -> Path:
        return self.cache_dir / "mpv.sock"

    @property
    def log(self) -> Path:
        return self.cache_dir / "mpv.log"

    @property
    def lock_file(self) -> Path:
        return self.cache_dir / "operation.lock"

    def ensure_data_dirs(self) -> None:
        self.audio_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.mpv_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    def ensure_cache_dir(self) -> None:
        self.cache_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    def ensure_playback_dirs(self) -> None:
        self.ensure_data_dirs()
        self.ensure_cache_dir()
        self.watch_later_dir.mkdir(parents=True, exist_ok=True, mode=0o700)

    def resolve_audio(self, filename: str) -> Path:
        candidate_name = Path(filename)
        if candidate_name.is_absolute() or candidate_name.name != filename:
            raise UnsafePathError(f"Unsafe managed audio filename: {filename!r}")
        candidate = self.audio_dir / filename
        if candidate.resolve().parent != self.audio_dir.resolve():
            raise UnsafePathError(f"Audio path leaves managed directory: {filename!r}")
        return candidate
