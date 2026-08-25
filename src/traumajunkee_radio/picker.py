from __future__ import annotations

import shutil
import subprocess
import sys
from dataclasses import dataclass
from collections.abc import Callable, Sequence
from typing import Protocol, TextIO

from .app import RadioService
from .errors import DependencyError, DuplicateStationError, TraumajunkeeRadioError, UsageError
from .models import PlaybackStatus, Station
from .ordering import station_menu_order


PAUSE_KEY = "ctrl-o"
RESTART_KEY = "ctrl-r"
STOP_KEY = "ctrl-s"
PLAYBACK_KEYS = (PAUSE_KEY, RESTART_KEY, STOP_KEY)

NAVIGATION_HINT = "arrows move  ·  type to search  ·  enter selects  ·  esc quits"
ACCELERATOR_HINT = f"{PAUSE_KEY} pause or resume  ·  {RESTART_KEY} start over  ·  {STOP_KEY} stop"


@dataclass(frozen=True, slots=True)
class PickerItem:
    kind: str
    key: str
    label: str

    def row(self) -> str:
        return f"{self.kind}\t{self.key}\t{self.label}\n"


@dataclass(frozen=True, slots=True)
class PickerResult:
    """One picker outcome.

    ``item`` is the highlighted row and ``key`` is the accelerator the user pressed, empty
    for a plain selection. An accelerator pressed while nothing matches the typed query
    arrives with no item, so callers that passed no ``expect`` keys always receive one.
    """

    item: PickerItem | None
    key: str = ""


class Picker(Protocol):
    def select(
        self,
        items: Sequence[PickerItem],
        prompt: str,
        *,
        header: str | None = None,
        expect: Sequence[str] = (),
    ) -> PickerResult | None: ...


class FzfPicker:
    def __init__(
        self,
        *,
        executable: str | None = None,
        runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
    ) -> None:
        self.executable = executable
        self.runner = runner

    def _executable(self) -> str:
        if self.executable is not None:
            return self.executable
        resolved = shutil.which("fzf")
        if resolved is None:
            raise DependencyError("fzf is not installed; run: brew install fzf")
        return resolved

    def select(
        self,
        items: Sequence[PickerItem],
        prompt: str,
        *,
        header: str | None = None,
        expect: Sequence[str] = (),
    ) -> PickerResult | None:
        choices = list(items)
        if not choices:
            return None
        rows = "".join(item.row() for item in choices)
        command = [
            self._executable(),
            "--height=80%",
            "--layout=reverse",
            "--border",
            "--no-multi",
            "--delimiter=\\t",
            "--with-nth=3..",
            f"--prompt={prompt}",
        ]
        if header:
            command.extend([f"--header={header}", "--header-first"])
        expected = [key for key in expect if key]
        if expected:
            command.append(f"--expect={','.join(expected)}")
        try:
            completed = self.runner(
                command,
                input=rows,
                text=True,
                capture_output=True,
                check=False,
            )
        except OSError as error:
            raise DependencyError(f"Could not start fzf: {error}") from error
        output = completed.stdout.rstrip("\n")
        lines = output.split("\n") if output else []
        pressed = ""
        if expected:
            pressed = lines.pop(0).strip() if lines else ""
            if pressed not in expected:
                pressed = ""
        if completed.returncode in {1, 130}:
            # fzf exits 1 when the typed query matches nothing, yet it still reports an
            # accelerator the user pressed. Honor the key rather than reading it as a cancel.
            if pressed:
                return PickerResult(item=None, key=pressed)
            return None
        if completed.returncode != 0:
            diagnostic = completed.stderr.strip() or f"fzf exited {completed.returncode}"
            raise DependencyError(f"Station picker failed: {diagnostic}")

        row = lines[0] if lines else ""
        if not row:
            if pressed:
                return PickerResult(item=None, key=pressed)
            raise DependencyError("fzf returned an invalid station selection")
        fields = row.split("\t", 2)
        if len(fields) != 3:
            raise DependencyError("fzf returned an invalid station selection")
        kind, key, _label = fields
        selected = next((item for item in choices if item.kind == kind and item.key == key), None)
        if selected is None:
            raise DependencyError("fzf returned an unknown station selection")
        return PickerResult(item=selected, key=pressed)


def select_station(
    stations: Sequence[Station],
    picker: Picker,
    *,
    prompt: str = "Station> ",
    header: str | None = None,
) -> Station | None:
    by_id = {station.youtube_id: station for station in stations}
    result = picker.select(
        [PickerItem("station", station.youtube_id, station.name) for station in stations],
        prompt,
        header=header,
    )
    if result is None or result.item is None:
        return None
    return by_id.get(result.item.key)


def _prompt(label: str, stdin: TextIO, stdout: TextIO) -> str:
    stdout.write(label)
    stdout.flush()
    value = stdin.readline()
    if value == "":
        return ""
    return value.rstrip("\r\n")


def _required_prompt(label: str, stdin: TextIO, stdout: TextIO) -> str:
    value = _prompt(label, stdin, stdout).strip()
    if not value:
        raise UsageError(f"A value is required for {label.rstrip(': ')}")
    return value


def run_add(
    service: RadioService,
    picker: Picker,
    *,
    stdin: TextIO = sys.stdin,
    stdout: TextIO = sys.stdout,
    url: str | None = None,
    name: str | None = None,
) -> int:
    source_url = url or _required_prompt("YouTube URL: ", stdin, stdout)
    station_name = name or _required_prompt("Station name: ", stdin, stdout)
    try:
        result = service.add(source_url, station_name)
    except DuplicateStationError as error:
        stdout.write(f"Already saved as: {error.station.name}\n")
        choice = picker.select(
            [
                PickerItem("duplicate", "play", "Play existing station"),
                PickerItem("duplicate", "rename", "Rename existing station"),
                PickerItem("duplicate", "cancel", "Cancel"),
            ],
            "Already saved> ",
        )
        if choice is None or choice.item is None or choice.item.key == "cancel":
            return 0
        if choice.item.key == "play":
            service.play(error.station.name, exact=True)
            stdout.write(f"Playing: {error.station.name}\n")
            return 0
        new_name = _required_prompt("New station name: ", stdin, stdout)
        renamed = service.rename(error.station.name, new_name, exact=True)
        stdout.write(f"Renamed: {renamed.name}\n")
        return 0
    stdout.write(f"Saved: {result.station.name}\n")
    return 0


def _run_rename(
    service: RadioService,
    stations: Sequence[Station],
    picker: Picker,
    stdin: TextIO,
    stdout: TextIO,
) -> int:
    station = select_station(stations, picker, prompt="Rename> ")
    if station is None:
        return 0
    new_name = _required_prompt("New station name: ", stdin, stdout)
    renamed = service.rename(station.name, new_name, exact=True)
    stdout.write(f"Renamed: {renamed.name}\n")
    return 0


def _run_delete(
    service: RadioService,
    stations: Sequence[Station],
    picker: Picker,
    stdin: TextIO,
    stdout: TextIO,
) -> int:
    station = select_station(stations, picker, prompt="Delete> ")
    if station is None:
        return 0
    confirmation = _prompt(f"Delete '{station.name}' and its audio? [y/N]: ", stdin, stdout)
    if confirmation.strip().casefold() not in {"y", "yes"}:
        stdout.write("Deletion cancelled.\n")
        return 0
    deleted = service.delete(station.name, exact=True)
    stdout.write(f"Deleted: {deleted.name}\n")
    return 0


def playback_items(playback: PlaybackStatus) -> list[PickerItem]:
    """Build the playback submenu for the current state.

    Start over is offered for downloaded stations only. A livestream is a stream to join,
    not media with a remembered position, so seeking it to zero has no clean meaning.
    """
    items = [
        PickerItem("playback", "resume", "Resume")
        if playback.paused
        else PickerItem("playback", "pause", "Pause")
    ]
    if playback.kind == "downloaded":
        items.append(PickerItem("playback", "restart", "Start over"))
    items.append(PickerItem("playback", "stop", "Stop"))
    items.append(PickerItem("playback", "back", "Back"))
    return items


def _apply_playback_action(service: RadioService, action: str, stdout: TextIO) -> None:
    if action == "pause":
        stdout.write(f"Paused: {service.pause().station_name}\n")
    elif action == "resume":
        stdout.write(f"Resumed: {service.resume().station_name}\n")
    elif action == "restart":
        stdout.write(f"Started over: {service.restart().station_name}\n")
    elif action == "stop":
        service.stop()
        stdout.write("Stopped\n")
    else:
        raise UsageError(f"Unknown playback action: {action}")


def _run_playback(
    service: RadioService,
    picker: Picker,
    stdout: TextIO,
    stderr: TextIO,
) -> None:
    playback = service.status()
    if playback.state == "stopped":
        stderr.write("Nothing is playing.\n")
        return
    result = picker.select(
        playback_items(playback),
        "Playback> ",
        header=f"{'Paused' if playback.paused else 'Now playing'}: {playback.station_name}",
    )
    if result is None or result.item is None or result.item.key == "back":
        return
    _apply_playback_action(service, result.item.key, stdout)


def _run_accelerator(
    service: RadioService,
    pressed: str,
    stdout: TextIO,
    stderr: TextIO,
) -> None:
    playback = service.status()
    if playback.state == "stopped":
        stderr.write("Nothing is playing.\n")
        return
    if pressed == PAUSE_KEY:
        _apply_playback_action(service, "resume" if playback.paused else "pause", stdout)
    elif pressed == RESTART_KEY:
        _apply_playback_action(service, "restart", stdout)
    elif pressed == STOP_KEY:
        _apply_playback_action(service, "stop", stdout)


def main_menu_items(
    stations: Sequence[Station],
    playback: PlaybackStatus,
) -> list[PickerItem]:
    items: list[PickerItem] = []
    if playback.state != "stopped":
        items.append(
            PickerItem("action", "playback", f"Playback controls: {playback.station_name}")
        )
    items.extend(PickerItem("station", station.youtube_id, station.name) for station in stations)
    items.append(PickerItem("action", "add", "Add a station"))
    if stations:
        items.append(PickerItem("action", "rename", "Rename a station"))
        items.append(PickerItem("action", "delete", "Delete a station"))
    items.append(PickerItem("action", "quit", "Quit"))
    return items


def main_menu_header(playback: PlaybackStatus) -> str:
    lines = []
    if playback.state != "stopped":
        lines.append(
            f"{'Paused' if playback.paused else 'Now playing'}: {playback.station_name}"
        )
    lines.append(NAVIGATION_HINT)
    if playback.state != "stopped":
        lines.append(ACCELERATOR_HINT)
    return "\n".join(lines)


def _dispatch(
    service: RadioService,
    picker: Picker,
    result: PickerResult,
    stations: Sequence[Station],
    stdin: TextIO,
    stdout: TextIO,
    stderr: TextIO,
) -> bool:
    """Perform one menu selection. Returns False only when the session should end."""
    if result.key in PLAYBACK_KEYS:
        _run_accelerator(service, result.key, stdout, stderr)
        return True
    item = result.item
    if item is None:
        return True
    if item.kind == "station":
        station = next((entry for entry in stations if entry.youtube_id == item.key), None)
        if station is None:
            return True
        played = service.play(station.name, exact=True)
        stdout.write(f"Playing: {played.station.name}\n")
        return True
    if item.key == "quit":
        return False
    if item.key == "playback":
        _run_playback(service, picker, stdout, stderr)
        return True
    if item.key == "add":
        run_add(service, picker, stdin=stdin, stdout=stdout)
        return True
    if item.key == "rename":
        _run_rename(service, stations, picker, stdin, stdout)
        return True
    if item.key == "delete":
        _run_delete(service, stations, picker, stdin, stdout)
        return True
    raise UsageError("Unknown picker action")


def run_session(
    service: RadioService,
    picker: Picker,
    *,
    stdin: TextIO = sys.stdin,
    stdout: TextIO = sys.stdout,
    stderr: TextIO = sys.stderr,
) -> int:
    """Run the interactive radio until the user quits.

    The process lives only while the menu is open. Quitting leaves the detached player
    running exactly as it was.
    """
    greeted = False
    while True:
        stations = service.list_stations()
        playback = service.status()
        if not stations and not greeted:
            stdout.write(
                "Welcome to traumajunkee-radio. Add your first station with one YouTube video "
                "or livestream URL.\n"
            )
        greeted = True
        ordered = station_menu_order(stations, now_playing_id=playback.youtube_id)
        result = picker.select(
            main_menu_items(ordered, playback),
            "Radio> ",
            header=main_menu_header(playback),
            expect=PLAYBACK_KEYS if playback.state != "stopped" else (),
        )
        if result is None:
            return 0
        try:
            if not _dispatch(service, picker, result, ordered, stdin, stdout, stderr):
                return 0
        except TraumajunkeeRadioError as error:
            # A failed action returns to the menu. Only a picker that cannot render at all
            # ends the session, and that propagates from picker.select above.
            stderr.write(f"Error: {error}\n")
        except KeyboardInterrupt:
            stderr.write("\nCancelled.\n")
