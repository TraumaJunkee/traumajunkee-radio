import io
import subprocess
import unittest

from traumajunkee_radio.app import AddResult, PlayResult
from traumajunkee_radio.errors import DuplicateStationError, NotFoundError, PlayerError
from traumajunkee_radio.models import PlaybackStatus, Station
from traumajunkee_radio.picker import (
    ACCELERATOR_HINT,
    NAVIGATION_HINT,
    PAUSE_KEY,
    PLAYBACK_KEYS,
    RESTART_KEY,
    STOP_KEY,
    FzfPicker,
    PickerItem,
    PickerResult,
    main_menu_header,
    main_menu_items,
    playback_items,
    run_session,
    select_station,
)


class RecordingRunner:
    def __init__(self, stdout: str, returncode: int = 0) -> None:
        self.stdout = stdout
        self.returncode = returncode
        self.calls: list[tuple[list[str], dict[str, object]]] = []

    def __call__(self, command, **kwargs):
        self.calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, self.returncode, self.stdout, "")


class ScriptedPicker:
    """A picker driven by a list of labels.

    An entry is a label to select, None to cancel, or ("key", "ctrl-o") to simulate an
    accelerator press. Every session test must end its script with a terminating entry.
    """

    def __init__(self, selections: list[object]) -> None:
        self.selections = selections
        self.menus: list[list[PickerItem]] = []
        self.prompts: list[str] = []
        self.headers: list[str | None] = []
        self.expected: list[tuple[str, ...]] = []

    def select(self, items, prompt, *, header=None, expect=()):
        available = list(items)
        self.menus.append(available)
        self.prompts.append(prompt)
        self.headers.append(header)
        self.expected.append(tuple(expect))
        wanted = self.selections.pop(0)
        if wanted is None:
            return None
        if isinstance(wanted, tuple):
            _marker, pressed = wanted
            return PickerResult(item=None, key=pressed)
        item = next(entry for entry in available if entry.label == wanted)
        return PickerResult(item=item)

    def labels(self, menu: int = 0) -> list[str]:
        return [item.label for item in self.menus[menu]]


class FakeService:
    def __init__(self, stations: list[Station]) -> None:
        self.stations = stations
        self.calls: list[tuple[object, ...]] = []
        self.playback_status = PlaybackStatus.stopped()
        self.add_error: Exception | None = None
        self.play_error: Exception | None = None
        self.restart_error: Exception | None = None

    def list_stations(self):
        self.calls.append(("list",))
        return self.stations

    def status(self):
        self.calls.append(("status",))
        return self.playback_status

    def play(self, query, *, exact=False):
        self.calls.append(("play", query, exact))
        if self.play_error:
            raise self.play_error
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

    def pause(self):
        self.calls.append(("pause",))
        self.playback_status = PlaybackStatus(
            state="paused",
            youtube_id=self.playback_status.youtube_id,
            station_name=self.playback_status.station_name,
            kind=self.playback_status.kind,
            paused=True,
            started_at=self.playback_status.started_at,
        )
        return self.playback_status

    def resume(self):
        self.calls.append(("resume",))
        self.playback_status = PlaybackStatus(
            state="playing",
            youtube_id=self.playback_status.youtube_id,
            station_name=self.playback_status.station_name,
            kind=self.playback_status.kind,
            paused=False,
            started_at=self.playback_status.started_at,
        )
        return self.playback_status

    def restart(self):
        self.calls.append(("restart",))
        if self.restart_error:
            raise self.restart_error
        return self.playback_status

    def stop(self):
        self.calls.append(("stop",))
        self.playback_status = PlaybackStatus.stopped()
        return self.playback_status


def playing(station: Station, *, paused: bool = False) -> PlaybackStatus:
    return PlaybackStatus(
        state="paused" if paused else "playing",
        youtube_id=station.youtube_id,
        station_name=station.name,
        kind=station.kind,
        paused=paused,
        started_at="2026-08-18T18:00:00Z",
    )


class FzfPickerTests(unittest.TestCase):
    def setUp(self):
        self.item = PickerItem("station", "abcdefghijk", "Morrowind Lo-Fi")
        self.row = "station\tabcdefghijk\tMorrowind Lo-Fi\n"

    def test_picker_uses_fzf_without_a_shell_and_returns_opaque_item(self):
        runner = RecordingRunner(self.row)
        picker = FzfPicker(executable="fzf", runner=runner)

        selected = picker.select([self.item], "Station> ")

        command, kwargs = runner.calls[0]
        self.assertEqual(command[0], "fzf")
        self.assertNotIn("shell", kwargs)
        self.assertIn("--no-multi", command)
        self.assertEqual(kwargs["input"], self.row)
        self.assertEqual(selected, PickerResult(item=self.item, key=""))

    def test_picker_escape_returns_none(self):
        picker = FzfPicker(executable="fzf", runner=RecordingRunner("", returncode=130))
        self.assertIsNone(picker.select([PickerItem("action", "quit", "Quit")], "Radio> "))

    def test_header_reaches_fzf_only_when_supplied(self):
        runner = RecordingRunner(self.row)
        picker = FzfPicker(executable="fzf", runner=runner)

        picker.select([self.item], "Radio> ", header="Now playing: X\nhint")
        picker.select([self.item], "Radio> ")

        self.assertIn("--header=Now playing: X\nhint", runner.calls[0][0])
        self.assertIn("--header-first", runner.calls[0][0])
        self.assertFalse([part for part in runner.calls[1][0] if part.startswith("--header")])

    def test_expect_keys_are_requested_and_a_plain_selection_still_parses(self):
        runner = RecordingRunner(f"\n{self.row}")
        picker = FzfPicker(executable="fzf", runner=runner)

        selected = picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS)

        self.assertIn(f"--expect={PAUSE_KEY},{RESTART_KEY},{STOP_KEY}", runner.calls[0][0])
        self.assertEqual(selected, PickerResult(item=self.item, key=""))

    def test_accelerator_press_reports_the_key_alongside_the_row(self):
        runner = RecordingRunner(f"{PAUSE_KEY}\n{self.row}")
        picker = FzfPicker(executable="fzf", runner=runner)

        selected = picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS)

        self.assertEqual(selected, PickerResult(item=self.item, key=PAUSE_KEY))

    def test_accelerator_press_with_no_matching_row_still_reports_the_key(self):
        runner = RecordingRunner(f"{STOP_KEY}\n")
        picker = FzfPicker(executable="fzf", runner=runner)

        selected = picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS)

        self.assertEqual(selected, PickerResult(item=None, key=STOP_KEY))

    def test_accelerator_survives_the_no_match_exit_code(self):
        # fzf exits 1 when the query matches nothing but still names the pressed key.
        # Reading that as a cancel would quit the session instead of acting.
        runner = RecordingRunner(f"{STOP_KEY}\n", returncode=1)
        picker = FzfPicker(executable="fzf", runner=runner)

        selected = picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS)

        self.assertEqual(selected, PickerResult(item=None, key=STOP_KEY))

    def test_no_match_without_an_accelerator_is_still_a_cancel(self):
        picker = FzfPicker(executable="fzf", runner=RecordingRunner("\n", returncode=1))
        self.assertIsNone(picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS))

    def test_escape_is_a_cancel_even_with_accelerators_armed(self):
        picker = FzfPicker(executable="fzf", runner=RecordingRunner("", returncode=130))
        self.assertIsNone(picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS))

    def test_an_unexpected_first_line_is_not_mistaken_for_a_key(self):
        runner = RecordingRunner(f"not-a-key\n{self.row}")
        picker = FzfPicker(executable="fzf", runner=runner)

        selected = picker.select([self.item], "Radio> ", expect=PLAYBACK_KEYS)

        self.assertEqual(selected, PickerResult(item=self.item, key=""))

    def test_empty_selection_without_expect_is_a_failure(self):
        picker = FzfPicker(executable="fzf", runner=RecordingRunner(""))
        with self.assertRaises(Exception):
            picker.select([self.item], "Radio> ")


class MenuShapeTests(unittest.TestCase):
    def setUp(self):
        self.station = Station.downloaded(
            youtube_id="abcdefghijk",
            name="Morrowind Lo-Fi",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            audio_filename="abcdefghijk.webm",
            source_title="Original title",
            now="2026-08-18T17:00:00Z",
        )
        self.live = Station.live(
            youtube_id="lmnopqrstuv",
            name="Claude FM",
            canonical_url="https://www.youtube.com/watch?v=lmnopqrstuv",
            live_status="is_live",
            source_title="Live title",
            now="2026-08-18T17:00:00Z",
        )

    def test_playback_controls_replace_the_standalone_stop_item(self):
        labels = [item.label for item in main_menu_items([self.station], playing(self.station))]

        self.assertEqual(labels[0], "Playback controls: Morrowind Lo-Fi")
        self.assertNotIn("Stop playback", labels)
        self.assertIn("Quit", labels)

    def test_stopped_menu_has_no_playback_controls(self):
        labels = [item.label for item in main_menu_items([self.station], PlaybackStatus.stopped())]

        self.assertNotIn("Playback controls: Morrowind Lo-Fi", labels)
        self.assertEqual(labels, ["Morrowind Lo-Fi", "Add a station", "Rename a station", "Delete a station", "Quit"])

    def test_empty_library_offers_only_add_and_quit(self):
        labels = [item.label for item in main_menu_items([], PlaybackStatus.stopped())]
        self.assertEqual(labels, ["Add a station", "Quit"])

    def test_playing_downloaded_station_can_pause_and_start_over(self):
        labels = [item.label for item in playback_items(playing(self.station))]
        self.assertEqual(labels, ["Pause", "Start over", "Stop", "Back"])

    def test_paused_downloaded_station_offers_resume(self):
        labels = [item.label for item in playback_items(playing(self.station, paused=True))]
        self.assertEqual(labels, ["Resume", "Start over", "Stop", "Back"])

    def test_live_station_is_never_offered_start_over(self):
        labels = [item.label for item in playback_items(playing(self.live))]
        self.assertEqual(labels, ["Pause", "Stop", "Back"])

        paused = [item.label for item in playback_items(playing(self.live, paused=True))]
        self.assertEqual(paused, ["Resume", "Stop", "Back"])

    def test_header_advertises_search_always_and_accelerators_when_playing(self):
        stopped = main_menu_header(PlaybackStatus.stopped())
        active = main_menu_header(playing(self.station))

        self.assertEqual(stopped, NAVIGATION_HINT)
        self.assertIn("Now playing: Morrowind Lo-Fi", active)
        self.assertIn(NAVIGATION_HINT, active)
        self.assertIn(ACCELERATOR_HINT, active)
        self.assertIn("Paused: Morrowind Lo-Fi", main_menu_header(playing(self.station, paused=True)))


class SessionTests(unittest.TestCase):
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

    def run_session(self, service, picker, *, stdin="", ):
        stdout = io.StringIO()
        stderr = io.StringIO()
        code = run_session(
            service,
            picker,
            stdin=io.StringIO(stdin),
            stdout=stdout,
            stderr=stderr,
        )
        return code, stdout.getvalue(), stderr.getvalue()

    def test_session_returns_to_the_menu_after_each_action_until_quit(self):
        service = FakeService([self.station])
        picker = ScriptedPicker(["Morrowind Lo-Fi", "Morrowind Lo-Fi", "Quit"])

        code, stdout, _stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertEqual(len(picker.menus), 3)
        self.assertEqual(stdout.count("Playing: Morrowind Lo-Fi"), 2)

    def test_escape_ends_the_session(self):
        service = FakeService([self.station])
        code, _stdout, _stderr = self.run_session(service, ScriptedPicker([None]))
        self.assertEqual(code, 0)

    def test_selecting_a_station_plays_it_by_exact_name(self):
        service = FakeService([self.station])
        picker = ScriptedPicker(["Morrowind Lo-Fi", "Quit"])

        code, stdout, _stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertIn(("play", "Morrowind Lo-Fi", True), service.calls)
        self.assertIn("Playing: Morrowind Lo-Fi", stdout)

    def test_first_run_explains_library_once_and_offers_add(self):
        service = FakeService([])
        picker = ScriptedPicker(["Add a station", "Quit"])
        service.add_error = NotFoundError("no station")

        code, stdout, _stderr = self.run_session(
            service, picker, stdin="https://youtu.be/abcdefghijk\nA name\n"
        )

        self.assertEqual(code, 0)
        self.assertEqual(stdout.count("Add your first station"), 1)
        self.assertIn("Add a station", picker.labels(0))

    def test_rename_and_delete_actions_use_a_station_picker(self):
        rename_service = FakeService([self.station])
        rename_picker = ScriptedPicker(["Rename a station", "Morrowind Lo-Fi", "Quit"])
        rename_code, _out, _err = self.run_session(
            rename_service, rename_picker, stdin="TES Radio\n"
        )
        delete_service = FakeService([self.station])
        delete_picker = ScriptedPicker(["Delete a station", "Morrowind Lo-Fi", "Quit"])
        delete_code, _out2, _err2 = self.run_session(
            delete_service, delete_picker, stdin="yes\n"
        )

        self.assertEqual(rename_code, 0)
        self.assertEqual(delete_code, 0)
        self.assertIn(("rename", "Morrowind Lo-Fi", "TES Radio", True), rename_service.calls)
        self.assertIn(("delete", "Morrowind Lo-Fi", True), delete_service.calls)

    def test_duplicate_add_can_play_existing_station_without_downloading(self):
        service = FakeService([self.station])
        service.add_error = DuplicateStationError(self.station)
        picker = ScriptedPicker(["Add a station", "Play existing station", "Quit"])

        code, _stdout, _stderr = self.run_session(
            service, picker, stdin="https://youtu.be/abcdefghijk\nAnother name\n"
        )

        self.assertEqual(code, 0)
        self.assertIn(("play", self.station.name, True), service.calls)

    def test_failed_action_reports_and_returns_to_the_menu(self):
        service = FakeService([self.station])
        service.play_error = NotFoundError("No saved station matches: gone")
        picker = ScriptedPicker(["Morrowind Lo-Fi", "Quit"])

        code, stdout, stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertIn("No saved station matches", stderr)
        self.assertNotIn("Playing:", stdout)
        self.assertEqual(len(picker.menus), 2)

    def test_playback_submenu_pauses_the_active_station(self):
        service = FakeService([self.station])
        service.playback_status = playing(self.station)
        picker = ScriptedPicker(["Playback controls: Morrowind Lo-Fi", "Pause", "Quit"])

        code, stdout, _stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertIn(("pause",), service.calls)
        self.assertIn("Paused: Morrowind Lo-Fi", stdout)
        self.assertEqual(picker.prompts[1], "Playback> ")

    def test_playback_submenu_back_changes_nothing(self):
        service = FakeService([self.station])
        service.playback_status = playing(self.station)
        picker = ScriptedPicker(["Playback controls: Morrowind Lo-Fi", "Back", "Quit"])

        code, _stdout, _stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertNotIn(("pause",), service.calls)
        self.assertNotIn(("stop",), service.calls)

    def test_accelerator_toggles_pause_then_resume(self):
        service = FakeService([self.station])
        service.playback_status = playing(self.station)
        picker = ScriptedPicker([("key", PAUSE_KEY), ("key", PAUSE_KEY), "Quit"])

        code, stdout, _stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertIn(("pause",), service.calls)
        self.assertIn(("resume",), service.calls)
        self.assertIn("Paused: Morrowind Lo-Fi", stdout)
        self.assertIn("Resumed: Morrowind Lo-Fi", stdout)

    def test_accelerators_are_offered_only_while_something_plays(self):
        service = FakeService([self.station])
        picker = ScriptedPicker([("key", STOP_KEY), "Quit"])

        _code, _stdout, stderr = self.run_session(service, picker)

        self.assertEqual(picker.expected[0], ())
        self.assertIn("Nothing is playing", stderr)

    def test_stop_accelerator_stops_and_the_menu_drops_playback_controls(self):
        service = FakeService([self.station])
        service.playback_status = playing(self.station)
        picker = ScriptedPicker([("key", STOP_KEY), "Quit"])

        code, stdout, _stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertEqual(picker.expected[0], PLAYBACK_KEYS)
        self.assertIn(("stop",), service.calls)
        self.assertIn("Stopped", stdout)
        self.assertNotIn("Playback controls: Morrowind Lo-Fi", picker.labels(1))

    def test_start_over_accelerator_on_a_live_station_reports_and_continues(self):
        service = FakeService([self.other])
        service.playback_status = playing(self.other)
        service.restart_error = PlayerError("A live station cannot start over")
        picker = ScriptedPicker([("key", RESTART_KEY), "Quit"])

        code, _stdout, stderr = self.run_session(service, picker)

        self.assertEqual(code, 0)
        self.assertIn("cannot start over", stderr)
        self.assertEqual(len(picker.menus), 2)

    def test_menu_puts_the_playing_station_first_then_recent_plays(self):
        recent = self.station.with_last_played(now="2026-08-20T10:00:00Z")
        older = self.other.with_last_played(now="2026-08-19T10:00:00Z")
        never = Station.downloaded(
            youtube_id="zyxwvutsrqp",
            name="Aardvark Radio",
            canonical_url="https://www.youtube.com/watch?v=zyxwvutsrqp",
            audio_filename="zyxwvutsrqp.webm",
            source_title="Never played",
            now="2026-08-18T17:00:00Z",
        )
        service = FakeService([recent, older, never])
        service.playback_status = playing(older)
        picker = ScriptedPicker(["Quit"])

        self.run_session(service, picker)

        labels = picker.labels(0)
        self.assertEqual(
            labels[:4],
            [
                "Playback controls: Claude FM",
                "Claude FM",
                "Morrowind Lo-Fi",
                "Aardvark Radio",
            ],
        )

    def test_select_station_preserves_station_identity(self):
        picker = ScriptedPicker(["Claude FM"])
        selected = select_station([self.station, self.other], picker, prompt="Match> ")
        self.assertEqual(selected, self.other)

    def test_select_station_cancel_returns_none(self):
        self.assertIsNone(select_station([self.station], ScriptedPicker([None])))


if __name__ == "__main__":
    unittest.main()
