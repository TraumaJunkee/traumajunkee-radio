import type { Station } from "./models.js";

export const ExitCode = {
  OK: 0,
  INTERNAL: 1,
  USAGE: 2,
  NOT_FOUND: 3,
  AMBIGUOUS: 4,
  OPERATION_FAILED: 5,
  CONFLICT: 6,
  CONFIRMATION_REQUIRED: 7,
} as const;

export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

export class TraumajunkeeRadioError extends Error {
  readonly exitCode: ExitCodeValue = ExitCode.INTERNAL;

  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export class UsageError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.USAGE;
}

/** A value failed validation: an empty station name, a malformed record. Reported as usage. */
export class ValidationError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.USAGE;
}

export class ConfirmationRequiredError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.CONFIRMATION_REQUIRED;
}

export class StorageError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.INTERNAL;
}

export class UnsafePathError extends StorageError {}

export class ConflictError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.CONFLICT;
}

export class DependencyError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.OPERATION_FAILED;
}

export class UnsupportedSourceError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.USAGE;
}

export class YouTubeError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.OPERATION_FAILED;
}

export class PlayerError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.OPERATION_FAILED;
}

export class NotFoundError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.NOT_FOUND;
}

export class DuplicateStationError extends ConflictError {
  readonly station: Station;

  constructor(station: Station) {
    super(`Already saved as: ${station.name}`);
    this.station = station;
  }
}

export class AmbiguousMatchError extends TraumajunkeeRadioError {
  override readonly exitCode: ExitCodeValue = ExitCode.AMBIGUOUS;
  readonly query: string;
  readonly candidates: Station[];

  constructor(query: string, candidates: readonly Station[]) {
    super(`Station query matches more than one station: ${query}`);
    this.query = query;
    this.candidates = [...candidates];
  }
}

export class UpcomingStreamError extends YouTubeError {}

export class ReplayProcessingError extends YouTubeError {}
