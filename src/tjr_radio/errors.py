from __future__ import annotations

from enum import IntEnum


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
