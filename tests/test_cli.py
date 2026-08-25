import io
import json
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path

from traumajunkee_radio import __version__
from traumajunkee_radio.app import AddResult, PlayResult
from traumajunkee_radio.cli import main, normalize_argv
from traumajunkee_radio.errors import AmbiguousMatchError, ExitCode, NotFoundError, PlayerError
from traumajunkee_radio.models import PlaybackStatus, Station
from traumajunkee_radio.picker import PickerItem, PickerResult


class NonInteractiveInput(io.StringIO):
    def isatty(self) -> bool:
        return False


class InteractiveInput(io.StringIO):
    def isatty(self) -> bool:
        return True


class ScriptedPicker:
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


class FakeService:
    def __init__(self, stations: list[Station]) -> None:
        self.stations = stations
        self.calls: list[tuple[object, ...]] = []
        self.play_error: Exception | None = None
        self.restart_error: Exception | None = None
        self.playback_status = PlaybackStatus.stopped()

    def list_stations(self) -> list[Station]:
        self.calls.append(("list",))
        return self.stations

    def play(self, query: str, *, exact: bool = False) -> PlayResult:
        self.calls.append(("play", query, exact))
        if self.play_error:
            raise self.play_error
        station = next(
            (item for item in self.stations if item.name.casefold() == query.casefold()),
            self.stations[0],
        )
        status = PlaybackStatus(
            state="playing",
            youtube_id=station.youtube_id,
            station_name=station.name,
            kind=station.kind,
            paused=False,
            started_at="2026-08-18T18:00:00Z",
        )
        return PlayResult(station=station, status=status, downloaded_now=False)

    def add(self, url: str, name: str) -> AddResult:
        self.calls.append(("add", url, name))
        return AddResult(station=self.stations[0], created=True)

    def status(self) -> PlaybackStatus:
        self.calls.append(("status",))
        return self.playback_status

    def pause(self) -> PlaybackStatus:
        self.calls.append(("pause",))
        return self.playback_status

    def resume(self) -> PlaybackStatus:
        self.calls.append(("resume",))
        return self.playback_status

    def restart(self) -> PlaybackStatus:
        self.calls.append(("restart",))
        if self.restart_error:
            raise self.restart_error
        return self.playback_status

    def stop(self) -> PlaybackStatus:
        self.calls.append(("stop",))
        return PlaybackStatus.stopped()

    def search(self, query: str, *, exact: bool = False) -> list[Station]:
        self.calls.append(("search", query, exact))
        return [
            item
            for item in self.stations
            if query.casefold() in item.name.casefold()
        ]

    def rename(self, query: str, name: str, *, exact: bool = False) -> Station:
        self.calls.append(("rename", query, name, exact))
        return self.stations[0].with_name(name, now="2026-08-18T19:00:00Z")

    def delete(self, query: str, *, exact: bool = False) -> Station:
        self.calls.append(("delete", query, exact))
        return self.stations[0]


class CliTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.root = Path(self.tempdir.name)
        self.environment = {
            "TRAUMAJUNKEE_RADIO_DATA_DIR": str(self.root / "data"),
            "TRAUMAJUNKEE_RADIO_CACHE_DIR": str(self.root / "cache"),
        }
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
            name="Morrowind Ambience",
            canonical_url="https://www.youtube.com/watch?v=lmnopqrstuv",
            live_status="is_live",
            source_title="Live title",
            now="2026-08-18T17:00:00Z",
        )
        self.service = FakeService([self.station])

    def run_cli(
        self,
        argv: list[str],
        *,
        service: FakeService | None = None,
        service_factory=None,
        stdin=None,
        picker_factory=None,
    ) -> tuple[int, str, str]:
        stdout = io.StringIO()
        stderr = io.StringIO()
        selected = service or self.service
        factory = service_factory or (lambda _paths: selected)
        with redirect_stdout(stdout), redirect_stderr(stderr):
            code = main(
                argv,
                environ=self.environment,
                stdin=stdin or NonInteractiveInput(),
                service_factory=factory,
                picker_factory=picker_factory,
            )
        return code, stdout.getvalue(), stderr.getvalue()

    def test_agent_help_is_read_only_and_documents_automation_contract(self):
        def forbidden_factory(_paths):
            raise AssertionError("help must not initialize the service")

        code, stdout, stderr = self.run_cli(
            ["--agent-help"], service_factory=forbidden_factory
        )

        self.assertEqual(code, 0)
        self.assertIn("traumajunkee-radio list --json", stdout)
        self.assertIn("--no-interactive", stdout)
        self.assertIn("Exit statuses", stdout)
        self.assertIn("Mutating commands", stdout)
        self.assertEqual(stderr, "")
        self.assertFalse((self.root / "data").exists())
        self.assertFalse((self.root / "cache").exists())

    def test_human_help_is_read_only_and_advertises_agent_help(self):
        def forbidden_factory(_paths):
            raise AssertionError("help must not initialize the service")

        code, stdout, stderr = self.run_cli(["--help"], service_factory=forbidden_factory)

        self.assertEqual(code, 0)
        self.assertIn("--agent-help", stdout)
        self.assertIn("traumajunkee-radio QUERY", stdout)
        self.assertIn("tjradio", stdout)
        self.assertEqual(stderr, "")
        self.assertFalse((self.root / "data").exists())

    def test_version_is_read_only(self):
        code, stdout, stderr = self.run_cli(
            ["--version"],
            service_factory=lambda _paths: self.fail("service initialized"),
        )

        self.assertEqual(code, 0)
        self.assertEqual(stdout, f"traumajunkee-radio {__version__}\n")
        self.assertEqual(stderr, "")

    def test_list_plain_prints_one_station_name_per_line(self):
        self.service.stations = [self.station, self.other]

        code, stdout, stderr = self.run_cli(["list"])

        self.assertEqual(code, 0)
        self.assertEqual(stdout, "Morrowind Lo-Fi\nMorrowind Ambience\n")
        self.assertEqual(stderr, "")

    def test_list_json_is_one_versioned_document(self):
        code, stdout, stderr = self.run_cli(["list", "--json"])

        self.assertEqual(code, 0)
        payload = json.loads(stdout)
        self.assertEqual(payload["schema_version"], 2)
        self.assertEqual(payload["stations"], [self.station.to_dict()])
        self.assertEqual(stderr, "")

    def test_shorthand_query_starts_station_without_picker(self):
        code, stdout, stderr = self.run_cli(["Morrowind"])

        self.assertEqual(code, 0)
        self.assertEqual(self.service.calls, [("play", "Morrowind", False)])
        self.assertIn("Playing: Morrowind Lo-Fi", stdout)
        self.assertEqual(stderr, "")

    def test_global_noninteractive_flag_can_precede_shorthand_query(self):
        self.assertEqual(
            normalize_argv(["--no-interactive", "Morrowind"]),
            ["--no-interactive", "play", "Morrowind"],
        )

    def test_ambiguous_noninteractive_query_prints_candidates(self):
        service = FakeService([self.station, self.other])
        service.play_error = AmbiguousMatchError("morrowind", service.stations)

        code, stdout, stderr = self.run_cli(
            ["--no-interactive", "play", "morrowind"], service=service
        )

        self.assertEqual(code, ExitCode.AMBIGUOUS)
        self.assertEqual(stdout, "Morrowind Lo-Fi\nMorrowind Ambience\n")
        self.assertIn("matches more than one", stderr)

    def test_add_requires_values_without_interaction(self):
        code, stdout, stderr = self.run_cli(["--no-interactive", "add"])

        self.assertEqual(code, ExitCode.USAGE)
        self.assertEqual(stdout, "")
        self.assertIn("URL and --name", stderr)
        self.assertEqual(self.service.calls, [])

    def test_add_with_values_is_noninteractive(self):
        code, stdout, stderr = self.run_cli(
            ["add", "https://youtu.be/abcdefghijk", "--name", "Morrowind Lo-Fi"]
        )

        self.assertEqual(code, 0)
        self.assertEqual(
            self.service.calls,
            [("add", "https://youtu.be/abcdefghijk", "Morrowind Lo-Fi")],
        )
        self.assertIn("Saved: Morrowind Lo-Fi", stdout)
        self.assertEqual(stderr, "")

    def test_delete_requires_yes_without_interaction(self):
        code, stdout, stderr = self.run_cli(["delete", "Morrowind"])

        self.assertEqual(code, ExitCode.CONFIRMATION_REQUIRED)
        self.assertEqual(stdout, "")
        self.assertIn("--yes", stderr)
        self.assertEqual(self.service.calls, [])

    def test_delete_yes_and_rename_are_scriptable(self):
        delete_code, _, _ = self.run_cli(["delete", "Morrowind", "--yes"])
        rename_code, stdout, _ = self.run_cli(
            ["rename", "Morrowind", "--name", "TES Radio"]
        )

        self.assertEqual(delete_code, 0)
        self.assertEqual(rename_code, 0)
        self.assertIn(("delete", "Morrowind", False), self.service.calls)
        self.assertIn(("rename", "Morrowind", "TES Radio", False), self.service.calls)
        self.assertIn("Renamed: TES Radio", stdout)

    def test_status_json_matches_agent_schema(self):
        self.service.playback_status = PlaybackStatus(
            state="paused",
            youtube_id=self.station.youtube_id,
            station_name=self.station.name,
            kind=self.station.kind,
            paused=True,
            started_at="2026-08-18T18:00:00Z",
        )

        code, stdout, stderr = self.run_cli(["status", "--json"])

        self.assertEqual(code, 0)
        self.assertEqual(json.loads(stdout), self.service.playback_status.to_dict())
        self.assertEqual(stderr, "")

    def test_typed_errors_map_to_stable_exit_status(self):
        self.service.play_error = NotFoundError("No saved station matches: jazz")

        code, stdout, stderr = self.run_cli(["play", "jazz"])

        self.assertEqual(code, ExitCode.NOT_FOUND)
        self.assertEqual(stdout, "")
        self.assertIn("No saved station", stderr)

    def test_no_arguments_in_tty_opens_main_picker(self):
        picker = ScriptedPicker(["Morrowind Lo-Fi", "Quit"])

        code, stdout, stderr = self.run_cli(
            [],
            stdin=InteractiveInput(),
            picker_factory=lambda: picker,
        )

        self.assertEqual(code, 0)
        self.assertIn(("play", "Morrowind Lo-Fi", True), self.service.calls)
        self.assertIn("Playing: Morrowind Lo-Fi", stdout)
        self.assertEqual(stderr, "")

    def test_no_interactive_never_constructs_picker(self):
        code, stdout, stderr = self.run_cli(
            ["--no-interactive"],
            stdin=InteractiveInput(),
            picker_factory=lambda: self.fail("picker initialized"),
        )

        self.assertEqual(code, ExitCode.USAGE)
        self.assertEqual(stdout, "")
        self.assertIn("No command supplied", stderr)

    def test_interactive_ambiguous_play_uses_narrowed_picker(self):
        service = FakeService([self.station, self.other])
        service.play_error = AmbiguousMatchError("morrowind", service.stations)
        original_play = service.play

        def play_once(query, *, exact=False):
            if not exact:
                return original_play(query, exact=exact)
            service.play_error = None
            return original_play(query, exact=exact)

        service.play = play_once
        picker = ScriptedPicker(["Morrowind Ambience"])

        code, stdout, stderr = self.run_cli(
            ["play", "morrowind"],
            service=service,
            stdin=InteractiveInput(),
            picker_factory=lambda: picker,
        )

        self.assertEqual(code, 0)
        self.assertIn(("play", "Morrowind Ambience", True), service.calls)
        self.assertIn("Playing: Morrowind Ambience", stdout)
        self.assertEqual(stderr, "")

    def test_interactive_add_prompts_for_missing_values(self):
        code, stdout, stderr = self.run_cli(
            ["add"],
            stdin=InteractiveInput("https://youtu.be/abcdefghijk\nMorrowind Lo-Fi\n"),
            picker_factory=lambda: ScriptedPicker([]),
        )

        self.assertEqual(code, 0)
        self.assertIn(("add", "https://youtu.be/abcdefghijk", "Morrowind Lo-Fi"), self.service.calls)
        self.assertIn("Saved: Morrowind Lo-Fi", stdout)
        self.assertEqual(stderr, "")

    def test_interactive_delete_can_confirm_without_yes_flag(self):
        code, stdout, stderr = self.run_cli(
            ["delete", "Morrowind"],
            stdin=InteractiveInput("yes\n"),
            picker_factory=lambda: ScriptedPicker([]),
        )

        self.assertEqual(code, 0)
        self.assertIn(("delete", "Morrowind", False), self.service.calls)
        self.assertIn("Deleted: Morrowind Lo-Fi", stdout)
        self.assertEqual(stderr, "")


    def test_new_commands_are_not_mistaken_for_station_queries(self):
        self.assertEqual(normalize_argv(["search", "morr"]), ["search", "morr"])
        self.assertEqual(normalize_argv(["restart"]), ["restart"])
        self.assertEqual(normalize_argv(["morr"]), ["play", "morr"])

    def test_search_prints_matches_without_playing(self):
        code, stdout, stderr = self.run_cli(["search", "morrowind"])

        self.assertEqual(code, ExitCode.OK)
        self.assertEqual(stdout, "Morrowind Lo-Fi\n")
        self.assertEqual(stderr, "")
        self.assertIn(("search", "morrowind", False), self.service.calls)
        self.assertNotIn(("play", "morrowind", False), self.service.calls)

    def test_search_json_is_one_versioned_document(self):
        code, stdout, _stderr = self.run_cli(["search", "morrowind", "--json"])

        payload = json.loads(stdout)
        self.assertEqual(code, ExitCode.OK)
        self.assertEqual(payload["schema_version"], 2)
        self.assertEqual(payload["query"], "morrowind")
        self.assertEqual([item["name"] for item in payload["stations"]], ["Morrowind Lo-Fi"])
        self.assertIn("last_played_at", payload["stations"][0])

    def test_search_with_no_match_succeeds_quietly(self):
        code, stdout, stderr = self.run_cli(["search", "nothing", "--json"])

        self.assertEqual(code, ExitCode.OK)
        self.assertEqual(json.loads(stdout)["stations"], [])
        self.assertEqual(stderr, "")

        plain_code, plain_stdout, _err = self.run_cli(["search", "nothing"])
        self.assertEqual(plain_code, ExitCode.OK)
        self.assertEqual(plain_stdout, "")

    def test_search_exact_is_forwarded(self):
        self.run_cli(["search", "Morrowind Lo-Fi", "--exact"])
        self.assertIn(("search", "Morrowind Lo-Fi", True), self.service.calls)

    def test_restart_reports_playback_state(self):
        self.service.playback_status = PlaybackStatus(
            state="playing",
            youtube_id=self.station.youtube_id,
            station_name=self.station.name,
            kind=self.station.kind,
            paused=False,
            started_at="2026-08-18T18:00:00Z",
        )

        code, stdout, stderr = self.run_cli(["restart"])

        self.assertEqual(code, ExitCode.OK)
        self.assertIn(("restart",), self.service.calls)
        self.assertEqual(stdout, "Playing: Morrowind Lo-Fi\n")
        self.assertEqual(stderr, "")

    def test_restart_on_a_live_station_fails_with_a_playback_status(self):
        self.service.restart_error = PlayerError("A live station cannot start over")

        code, stdout, stderr = self.run_cli(["restart"])

        self.assertEqual(code, ExitCode.OPERATION_FAILED)
        self.assertEqual(stdout, "")
        self.assertIn("cannot start over", stderr)

    def test_agent_help_documents_the_new_commands(self):
        _code, stdout, _stderr = self.run_cli(["--agent-help"])

        self.assertIn("search", stdout)
        self.assertIn("restart", stdout)
        self.assertIn('"schema_version": 2', stdout)


if __name__ == "__main__":
    unittest.main()
