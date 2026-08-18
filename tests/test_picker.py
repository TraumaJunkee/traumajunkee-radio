import io
import subprocess
import unittest

from traumajunkee_radio.app import AddResult, PlayResult
from traumajunkee_radio.errors import DuplicateStationError
from traumajunkee_radio.models import PlaybackStatus, Station
from traumajunkee_radio.picker import FzfPicker, PickerItem, run_main_menu, select_station


class RecordingRunner:
    def __init__(self, stdout: str, returncode: int = 0) -> None:
        self.stdout = stdout
        self.returncode = returncode
        self.calls: list[tuple[list[str], dict[str, object]]] = []

    def __call__(self, command, **kwargs):
        self.calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, self.returncode, self.stdout, "")


class ScriptedPicker:
    def __init__(self, selections: list[str | None]) -> None:
        self.selections = selections
        self.menus: list[list[PickerItem]] = []

    def select(self, items, prompt):
        available = list(items)
        self.menus.append(available)
        wanted = self.selections.pop(0)
        if wanted is None:
            return None
        return next(item for item in available if item.label == wanted)


class FakeService:
    def __init__(self, stations: list[Station]) -> None:
        self.stations = stations
        self.calls: list[tuple[object, ...]] = []
        self.playback_status = PlaybackStatus.stopped()
        self.add_error: Exception | None = None

    def list_stations(self):
        self.calls.append(("list",))
        return self.stations

    def status(self):
        self.calls.append(("status",))
        return self.playback_status

    def play(self, query, *, exact=False):
        self.calls.append(("play", query, exact))
        station = next(
            (item for item in self.stations if item.name.casefold() == query.casefold()),
            self.stations[0],
        )
        return PlayResult(station, self.playback_status, False)

    def add(self, url, name):
        self.calls.append(("add", url, name))
        if self.add_error:
            raise self.add_error
        return AddResult(self.stations[0], True)

    def rename(self, query, name, *, exact=False):
        self.calls.append(("rename", query, name, exact))
        return self.stations[0].with_name(name, now="2026-08-18T20:00:00Z")

    def delete(self, query, *, exact=False):
        self.calls.append(("delete", query, exact))
        return self.stations[0]

    def stop(self):
        self.calls.append(("stop",))
        return PlaybackStatus.stopped()


class PickerTests(unittest.TestCase):
    def setUp(self):
        self.station = Station.downloaded(
            youtube_id="abcdefghijk",
            name="Morrowind Lo-Fi",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            audio_filename="abcdefghijk.webm",
            source_title="Original title",
            now="2026-08-18T17:00:00Z",
        )
        self.other = Station.live(
            youtube_id="lmnopqrstuv",
            name="Claude FM",
            canonical_url="https://www.youtube.com/watch?v=lmnopqrstuv",
            live_status="is_live",
            source_title="Live title",
            now="2026-08-18T17:00:00Z",
        )

    def test_picker_uses_fzf_without_a_shell_and_returns_opaque_item(self):
        row = "station\tabcdefghijk\tMorrowind Lo-Fi\n"
        runner = RecordingRunner(row)
        picker = FzfPicker(executable="fzf", runner=runner)
        item = PickerItem("station", "abcdefghijk", "Morrowind Lo-Fi")

        selected = picker.select([item], "Station> ")

        command, kwargs = runner.calls[0]
        self.assertEqual(command[0], "fzf")
        self.assertNotIn("shell", kwargs)
        self.assertIn("--no-multi", command)
        self.assertEqual(kwargs["input"], row)
        self.assertEqual(selected, item)

    def test_picker_escape_returns_none(self):
        picker = FzfPicker(executable="fzf", runner=RecordingRunner("", returncode=130))
        self.assertIsNone(picker.select([PickerItem("action", "quit", "Quit")], "Radio> "))

    def test_main_menu_shows_contextual_stop_and_plays_exact_selection(self):
        service = FakeService([self.station])
        service.playback_status = PlaybackStatus(
            state="playing",
            youtube_id=self.station.youtube_id,
            station_name=self.station.name,
            kind=self.station.kind,
            paused=False,
            started_at="2026-08-18T18:00:00Z",
        )
        picker = ScriptedPicker(["Morrowind Lo-Fi"])

        code = run_main_menu(service, picker, stdin=io.StringIO(), stdout=io.StringIO())

        self.assertEqual(code, 0)
        self.assertIn("Stop playback", [item.label for item in picker.menus[0]])
        self.assertIn(("play", "Morrowind Lo-Fi", True), service.calls)

    def test_first_run_explains_library_and_offers_add(self):
        service = FakeService([])
        picker = ScriptedPicker(["Quit"])
        output = io.StringIO()

        code = run_main_menu(service, picker, stdin=io.StringIO(), stdout=output)

        self.assertEqual(code, 0)
        self.assertIn("Add your first station", output.getvalue())
        self.assertIn("Add a station", [item.label for item in picker.menus[0]])

    def test_main_menu_rename_and_delete_actions_use_station_picker(self):
        rename_service = FakeService([self.station])
        rename_picker = ScriptedPicker(["Rename a station", "Morrowind Lo-Fi"])
        rename_code = run_main_menu(
            rename_service,
            rename_picker,
            stdin=io.StringIO("TES Radio\n"),
            stdout=io.StringIO(),
        )
        delete_service = FakeService([self.station])
        delete_picker = ScriptedPicker(["Delete a station", "Morrowind Lo-Fi"])
        delete_code = run_main_menu(
            delete_service,
            delete_picker,
            stdin=io.StringIO("yes\n"),
            stdout=io.StringIO(),
        )

        self.assertEqual(rename_code, 0)
        self.assertEqual(delete_code, 0)
        self.assertIn(("rename", "Morrowind Lo-Fi", "TES Radio", True), rename_service.calls)
        self.assertIn(("delete", "Morrowind Lo-Fi", True), delete_service.calls)

    def test_duplicate_add_can_play_existing_station_without_downloading(self):
        service = FakeService([self.station])
        service.add_error = DuplicateStationError(self.station)
        picker = ScriptedPicker(["Add a station", "Play existing station"])

        code = run_main_menu(
            service,
            picker,
            stdin=io.StringIO("https://youtu.be/abcdefghijk\nAnother name\n"),
            stdout=io.StringIO(),
        )

        self.assertEqual(code, 0)
        self.assertIn(("play", self.station.name, True), service.calls)

    def test_select_station_preserves_station_identity(self):
        picker = ScriptedPicker(["Claude FM"])
        selected = select_station([self.station, self.other], picker, prompt="Match> ")
        self.assertEqual(selected, self.other)


if __name__ == "__main__":
    unittest.main()
