from __future__ import annotations

import shutil
import subprocess
import sys
from dataclasses import dataclass
from collections.abc import Callable, Sequence
from typing import Protocol, TextIO

from .app import RadioService
from .errors import DependencyError, DuplicateStationError, UsageError
from .models import Station


@dataclass(frozen=True, slots=True)
class PickerItem:
    kind: str
    key: str
    label: str

    def row(self) -> str:
        return f"{self.kind}\t{self.key}\t{self.label}\n"


class Picker(Protocol):
    def select(self, items: Sequence[PickerItem], prompt: str) -> PickerItem | None: ...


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

    def select(self, items: Sequence[PickerItem], prompt: str) -> PickerItem | None:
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
        if completed.returncode in {1, 130}:
            return None
        if completed.returncode != 0:
            diagnostic = completed.stderr.strip() or f"fzf exited {completed.returncode}"
            raise DependencyError(f"Station picker failed: {diagnostic}")
        fields = completed.stdout.rstrip("\n").split("\t", 2)
        if len(fields) != 3:
            raise DependencyError("fzf returned an invalid station selection")
        kind, key, _label = fields
        selected = next((item for item in choices if item.kind == kind and item.key == key), None)
        if selected is None:
            raise DependencyError("fzf returned an unknown station selection")
        return selected


def select_station(
    stations: Sequence[Station],
    picker: Picker,
    *,
    prompt: str = "Station> ",
) -> Station | None:
    by_id = {station.youtube_id: station for station in stations}
    selected = picker.select(
        [PickerItem("station", station.youtube_id, station.name) for station in stations],
        prompt,
    )
    if selected is None:
        return None
    return by_id.get(selected.key)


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
        if choice is None or choice.key == "cancel":
            return 0
        if choice.key == "play":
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


def run_main_menu(
    service: RadioService,
    picker: Picker,
    *,
    stdin: TextIO = sys.stdin,
    stdout: TextIO = sys.stdout,
) -> int:
    stations = service.list_stations()
    playback = service.status()
    if not stations:
        stdout.write(
            "Welcome to traumajunkee-radio. Add your first station with one YouTube video "
            "or livestream URL.\n"
        )

    items = [
        PickerItem("station", station.youtube_id, station.name) for station in stations
    ]
    items.append(PickerItem("action", "add", "Add a station"))
    if stations:
        items.extend(
            [
                PickerItem("action", "rename", "Rename a station"),
                PickerItem("action", "delete", "Delete a station"),
            ]
        )
    if playback.state != "stopped":
        items.append(PickerItem("action", "stop", "Stop playback"))
        stdout.write(f"Now playing: {playback.station_name}\n")
    items.append(PickerItem("action", "quit", "Quit"))

    selected = picker.select(items, "Radio> ")
    if selected is None or selected.key == "quit":
        return 0
    if selected.kind == "station":
        station = next(item for item in stations if item.youtube_id == selected.key)
        service.play(station.name, exact=True)
        stdout.write(f"Playing: {station.name}\n")
        return 0
    if selected.key == "add":
        return run_add(service, picker, stdin=stdin, stdout=stdout)
    if selected.key == "rename":
        return _run_rename(service, stations, picker, stdin, stdout)
    if selected.key == "delete":
        return _run_delete(service, stations, picker, stdin, stdout)
    if selected.key == "stop":
        service.stop()
        stdout.write("Stopped\n")
        return 0
    raise UsageError("Unknown picker action")
