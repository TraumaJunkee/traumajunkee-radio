from __future__ import annotations

from enum import IntEnum
from typing import TYPE_CHECKING, Sequence

if TYPE_CHECKING:
    from .models import Station


class ExitCode(IntEnum):
    OK = 0
    INTERNAL = 1
    USAGE = 2
    NOT_FOUND = 3
    AMBIGUOUS = 4
    OPERATION_FAILED = 5
    CONFLICT = 6
    CONFIRMATION_REQUIRED = 7


class TjrRadioError(Exception):
    exit_code = ExitCode.INTERNAL


class UsageError(TjrRadioError):
    exit_code = ExitCode.USAGE


class ConfirmationRequiredError(TjrRadioError):
    exit_code = ExitCode.CONFIRMATION_REQUIRED


class StorageError(TjrRadioError):
    exit_code = ExitCode.INTERNAL


class UnsafePathError(StorageError):
    pass


class ConflictError(TjrRadioError):
    exit_code = ExitCode.CONFLICT


class DependencyError(TjrRadioError):
    exit_code = ExitCode.OPERATION_FAILED


class UnsupportedSourceError(TjrRadioError):
    exit_code = ExitCode.USAGE


class YouTubeError(TjrRadioError):
    exit_code = ExitCode.OPERATION_FAILED


class PlayerError(TjrRadioError):
    exit_code = ExitCode.OPERATION_FAILED


class NotFoundError(TjrRadioError):
    exit_code = ExitCode.NOT_FOUND


class DuplicateStationError(ConflictError):
    def __init__(self, station: Station):
        self.station = station
        super().__init__(f"Already saved as: {station.name}")


class AmbiguousMatchError(TjrRadioError):
    exit_code = ExitCode.AMBIGUOUS

    def __init__(self, query: str, candidates: Sequence[Station]):
        self.query = query
        self.candidates = list(candidates)
        super().__init__(f"Station query matches more than one station: {query}")


class UpcomingStreamError(YouTubeError):
    pass


class ReplayProcessingError(YouTubeError):
    pass
