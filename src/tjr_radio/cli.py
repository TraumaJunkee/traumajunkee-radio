from __future__ import annotations

import argparse
import json
import os
import sys
from collections.abc import Callable, Mapping, Sequence
from typing import TextIO

from . import __version__
from .app import RadioService
from .errors import (
    AmbiguousMatchError,
    ConfirmationRequiredError,
    ExitCode,
    TjrRadioError,
    UsageError,
)
from .help_text import AGENT_HELP, HUMAN_DESCRIPTION, HUMAN_EPILOG
from .paths import AppPaths


COMMANDS = {"play", "add", "list", "status", "pause", "resume", "stop", "rename", "delete"}


def normalize_argv(argv: Sequence[str]) -> list[str]:
    """Turn a bare station query into the explicit ``play`` command."""
    arguments = list(argv)
    global_options = [item for item in arguments if item == "--no-interactive"]
    arguments = [item for item in arguments if item != "--no-interactive"]
    if arguments and arguments[0] not in COMMANDS and not arguments[0].startswith("-"):
        arguments.insert(0, "play")
    return global_options + arguments


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tjr-radio",
        description=HUMAN_DESCRIPTION,
        epilog=HUMAN_EPILOG,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "--no-interactive",
        action="store_true",
        help="never open a picker or prompt",
    )
    parser.add_argument(
        "--agent-help",
        action="store_true",
        help="print the stable automation contract and exit",
    )
    parser.add_argument("--version", action="store_true", help="print the installed version and exit")
    commands = parser.add_subparsers(dest="command", metavar="COMMAND")

    play = commands.add_parser("play", help="find and play a saved station")
    play.add_argument("query", nargs="+", metavar="QUERY")
    play.add_argument("--exact", action="store_true", help="require an exact station name")

    add = commands.add_parser("add", help="save one YouTube video or livestream")
    add.add_argument("url", nargs="?", metavar="URL")
    add.add_argument("--name", metavar="NAME")

    listing = commands.add_parser("list", help="print saved stations without a picker")
    listing.add_argument("--json", action="store_true", help="print the complete JSON registry")

    status = commands.add_parser("status", help="print controlled playback status")
    status.add_argument("--json", action="store_true", help="print the status JSON document")

    commands.add_parser("pause", help="pause controlled playback")
    commands.add_parser("resume", help="resume controlled playback")
    commands.add_parser("stop", help="stop controlled playback")

    rename = commands.add_parser("rename", help="rename a saved station")
    rename.add_argument("query", nargs="+", metavar="QUERY")
    rename.add_argument("--name", metavar="NAME")
    rename.add_argument("--exact", action="store_true", help="require an exact station name")

    delete = commands.add_parser("delete", help="delete a station and its managed audio")
    delete.add_argument("query", nargs="+", metavar="QUERY")
    delete.add_argument("--yes", action="store_true", help="confirm permanent deletion")
    delete.add_argument("--exact", action="store_true", help="require an exact station name")
    return parser


def _print_json(payload: object) -> None:
    print(json.dumps(payload, ensure_ascii=False, sort_keys=True))


def _print_status(status: object) -> None:
    state = status.state
    if state == "stopped":
        print("Stopped")
    elif state == "paused":
        print(f"Paused: {status.station_name}")
    else:
        print(f"Playing: {status.station_name}")


def _run_command(args: argparse.Namespace, service: RadioService, stdin: TextIO) -> int:
    command = args.command
    if command == "list":
        stations = service.list_stations()
        if args.json:
            _print_json({"schema_version": 1, "stations": [station.to_dict() for station in stations]})
        else:
            for station in stations:
                print(station.name)
        return ExitCode.OK

    if command == "status":
        status = service.status()
        if args.json:
            _print_json(status.to_dict())
        else:
            _print_status(status)
        return ExitCode.OK

    if command == "play":
        result = service.play(" ".join(args.query), exact=args.exact)
        print(f"Playing: {result.station.name}")
        return ExitCode.OK

    if command == "add":
        if not args.url or not args.name:
            raise UsageError("add requires URL and --name when interaction is unavailable")
        result = service.add(args.url, args.name)
        print(f"Saved: {result.station.name}")
        return ExitCode.OK

    if command == "rename":
        if not args.name:
            raise UsageError("rename requires --name when interaction is unavailable")
        station = service.rename(" ".join(args.query), args.name, exact=args.exact)
        print(f"Renamed: {station.name}")
        return ExitCode.OK

    if command == "delete":
        if not args.yes:
            raise ConfirmationRequiredError("delete requires --yes when interaction is unavailable")
        station = service.delete(" ".join(args.query), exact=args.exact)
        print(f"Deleted: {station.name}")
        return ExitCode.OK

    if command in {"pause", "resume", "stop"}:
        status = getattr(service, command)()
        _print_status(status)
        return ExitCode.OK

    if args.no_interactive or not stdin.isatty():
        raise UsageError("No command supplied. Use list, play QUERY, or --agent-help")
    raise UsageError("Interactive picker is not available yet")


def main(
    argv: Sequence[str] | None = None,
    *,
    environ: Mapping[str, str] | None = None,
    stdin: TextIO | None = None,
    service_factory: Callable[[AppPaths], RadioService] | None = None,
) -> int:
    arguments = normalize_argv(sys.argv[1:] if argv is None else argv)
    input_stream = sys.stdin if stdin is None else stdin

    if "--agent-help" in arguments:
        print(AGENT_HELP, end="")
        return ExitCode.OK
    if "--version" in arguments:
        print(f"tjr-radio {__version__}")
        return ExitCode.OK

    parser = _parser()
    try:
        args = parser.parse_args(arguments)
    except SystemExit as error:
        return int(error.code)

    factory = service_factory or RadioService
    try:
        paths = AppPaths.from_environment(os.environ if environ is None else environ)
        service = factory(paths)
        return int(_run_command(args, service, input_stream))
    except AmbiguousMatchError as error:
        for station in error.candidates:
            print(station.name)
        print(f"Error: {error}", file=sys.stderr)
        return int(error.exit_code)
    except TjrRadioError as error:
        print(f"Error: {error}", file=sys.stderr)
        return int(error.exit_code)
    except ValueError as error:
        print(f"Error: {error}", file=sys.stderr)
        return int(ExitCode.USAGE)
    except Exception as error:
        print(f"Internal error: {error}", file=sys.stderr)
        return int(ExitCode.INTERNAL)


if __name__ == "__main__":
    raise SystemExit(main())
