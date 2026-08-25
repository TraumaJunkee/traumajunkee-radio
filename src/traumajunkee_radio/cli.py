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
    TraumajunkeeRadioError,
    UsageError,
)
from .help_text import AGENT_HELP, HUMAN_DESCRIPTION, HUMAN_EPILOG
from .paths import AppPaths
from .picker import FzfPicker, Picker, run_add, run_session, select_station
from .storage import SCHEMA_VERSION


# Any command name missing from this set is treated as a bare station query by
# normalize_argv, so a new subcommand must be registered here as well.
COMMANDS = {
    "play",
    "add",
    "list",
    "search",
    "status",
    "pause",
    "resume",
    "stop",
    "restart",
    "rename",
    "delete",
}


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
        prog="traumajunkee-radio",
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

    search = commands.add_parser("search", help="find saved stations without playing one")
    search.add_argument("query", nargs="+", metavar="QUERY")
    search.add_argument("--exact", action="store_true", help="require an exact station name")
    search.add_argument("--json", action="store_true", help="print the matches as JSON")

    status = commands.add_parser("status", help="print controlled playback status")
    status.add_argument("--json", action="store_true", help="print the status JSON document")

    commands.add_parser("pause", help="pause controlled playback")
    commands.add_parser("resume", help="resume controlled playback")
    commands.add_parser("restart", help="play the controlled station from the beginning")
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


def _interactive_value(label: str, stdin: TextIO) -> str:
    print(label, end="", flush=True)
    value = stdin.readline().strip()
    if not value:
        raise UsageError(f"A value is required for {label.rstrip(': ')}")
    return value


def _run_command(
    args: argparse.Namespace,
    service: RadioService,
    stdin: TextIO,
    *,
    interactive: bool,
    get_picker: Callable[[], Picker],
) -> int:
    command = args.command
    if command == "list":
        stations = service.list_stations()
        if args.json:
            _print_json(
                {
                    "schema_version": SCHEMA_VERSION,
                    "stations": [station.to_dict() for station in stations],
                }
            )
        else:
            for station in stations:
                print(station.name)
        return ExitCode.OK

    if command == "search":
        query = " ".join(args.query)
        matches = service.search(query, exact=args.exact)
        if args.json:
            _print_json(
                {
                    "schema_version": SCHEMA_VERSION,
                    "query": query,
                    "stations": [station.to_dict() for station in matches],
                }
            )
        else:
            for station in matches:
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
        if interactive:
            return run_add(
                service,
                get_picker(),
                stdin=stdin,
                stdout=sys.stdout,
                url=args.url,
                name=args.name,
            )
        if not args.url or not args.name:
            raise UsageError("add requires URL and --name when interaction is unavailable")
        result = service.add(args.url, args.name)
        print(f"Saved: {result.station.name}")
        return ExitCode.OK

    if command == "rename":
        if not args.name and interactive:
            args.name = _interactive_value("New station name: ", stdin)
        if not args.name:
            raise UsageError("rename requires --name when interaction is unavailable")
        station = service.rename(" ".join(args.query), args.name, exact=args.exact)
        print(f"Renamed: {station.name}")
        return ExitCode.OK

    if command == "delete":
        if not args.yes:
            if not interactive:
                raise ConfirmationRequiredError("delete requires --yes when interaction is unavailable")
            confirmation = _interactive_value("Delete the matched station and its audio? [y/N]: ", stdin)
            if confirmation.casefold() not in {"y", "yes"}:
                print("Deletion cancelled.")
                return ExitCode.OK
        station = service.delete(" ".join(args.query), exact=args.exact)
        print(f"Deleted: {station.name}")
        return ExitCode.OK

    if command in {"pause", "resume", "restart", "stop"}:
        status = getattr(service, command)()
        _print_status(status)
        return ExitCode.OK

    if not interactive:
        raise UsageError("No command supplied. Use list, play QUERY, or --agent-help")
    return run_session(service, get_picker(), stdin=stdin, stdout=sys.stdout, stderr=sys.stderr)


def main(
    argv: Sequence[str] | None = None,
    *,
    environ: Mapping[str, str] | None = None,
    stdin: TextIO | None = None,
    service_factory: Callable[[AppPaths], RadioService] | None = None,
    picker_factory: Callable[[], Picker] | None = None,
) -> int:
    arguments = normalize_argv(sys.argv[1:] if argv is None else argv)
    input_stream = sys.stdin if stdin is None else stdin

    if "--agent-help" in arguments:
        print(AGENT_HELP, end="")
        return ExitCode.OK
    if "--version" in arguments:
        print(f"traumajunkee-radio {__version__}")
        return ExitCode.OK

    parser = _parser()
    try:
        args = parser.parse_args(arguments)
    except SystemExit as error:
        return int(error.code)

    factory = service_factory or RadioService
    make_picker = picker_factory or FzfPicker
    selected_picker: Picker | None = None

    def get_picker() -> Picker:
        nonlocal selected_picker
        if selected_picker is None:
            selected_picker = make_picker()
        return selected_picker

    try:
        paths = AppPaths.from_environment(os.environ if environ is None else environ)
        service = factory(paths)
        interactive = not args.no_interactive and input_stream.isatty()
        return int(
            _run_command(
                args,
                service,
                input_stream,
                interactive=interactive,
                get_picker=get_picker,
            )
        )
    except AmbiguousMatchError as error:
        if not args.no_interactive and input_stream.isatty():
            station = select_station(error.candidates, get_picker(), prompt="Match> ")
            if station is None:
                return int(ExitCode.OK)
            try:
                if args.command == "play":
                    result = service.play(station.name, exact=True)
                    print(f"Playing: {result.station.name}")
                elif args.command == "rename":
                    new_name = args.name or _interactive_value("New station name: ", input_stream)
                    renamed = service.rename(station.name, new_name, exact=True)
                    print(f"Renamed: {renamed.name}")
                elif args.command == "delete":
                    if not args.yes:
                        confirmation = _interactive_value(
                            f"Delete '{station.name}' and its audio? [y/N]: ", input_stream
                        )
                        if confirmation.casefold() not in {"y", "yes"}:
                            print("Deletion cancelled.")
                            return int(ExitCode.OK)
                    deleted = service.delete(station.name, exact=True)
                    print(f"Deleted: {deleted.name}")
                else:
                    raise error
                return int(ExitCode.OK)
            except TraumajunkeeRadioError as selected_error:
                print(f"Error: {selected_error}", file=sys.stderr)
                return int(selected_error.exit_code)
        for station in error.candidates:
            print(station.name)
        print(f"Error: {error}", file=sys.stderr)
        return int(error.exit_code)
    except TraumajunkeeRadioError as error:
        print(f"Error: {error}", file=sys.stderr)
        return int(error.exit_code)
    except ValueError as error:
        print(f"Error: {error}", file=sys.stderr)
        return int(ExitCode.USAGE)
    except KeyboardInterrupt:
        print("Cancelled.", file=sys.stderr)
        return int(ExitCode.OK)
    except Exception as error:
        print(f"Internal error: {error}", file=sys.stderr)
        return int(ExitCode.INTERNAL)


if __name__ == "__main__":
    raise SystemExit(main())
