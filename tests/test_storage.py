import json
import tempfile
import threading
import unittest
from pathlib import Path

from traumajunkee_radio.errors import ConflictError, StorageError, UnsafePathError
from traumajunkee_radio.models import RuntimeState, Station
from traumajunkee_radio.paths import AppPaths
from traumajunkee_radio.storage import RuntimeStore, StationStore, operation_lock


class StorageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.paths = AppPaths.for_test(Path(self.tempdir.name))
        self.store = StationStore(self.paths)

    @staticmethod
    def station(
        youtube_id: str = "abcdefghijk",
        name: str = "TES Morrowind Lo-Fi",
    ) -> Station:
        return Station.downloaded(
            youtube_id=youtube_id,
            name=name,
            canonical_url=f"https://www.youtube.com/watch?v={youtube_id}",
            audio_filename=f"{youtube_id}.webm",
            source_title="Original title",
            now="2026-08-18T18:00:00Z",
        )

    def test_missing_registry_lists_no_stations_without_creating_directories(self):
        self.assertEqual(self.store.list(), [])
        self.assertFalse(self.paths.data_dir.exists())

    def test_registry_round_trip_uses_versioned_schema(self):
        station = self.station()

        self.store.add(station)

        self.assertEqual(self.store.list(), [station])
        payload = json.loads(self.paths.registry.read_text(encoding="utf-8"))
        self.assertEqual(payload["schema_version"], 2)
        self.assertEqual(payload["stations"], [station.to_dict()])
        self.assertEqual(list(self.paths.data_dir.glob(".stations.json.*")), [])

    def test_duplicate_youtube_id_is_rejected(self):
        self.store.add(self.station())

        with self.assertRaises(ConflictError):
            self.store.add(self.station(name="Another name"))

    def test_names_are_unique_after_casefold_and_trim(self):
        self.store.add(self.station(name="Morrowind"))

        with self.assertRaises(ConflictError):
            self.store.add(self.station(youtube_id="lmnopqrstuv", name="  MORROWIND  "))

    def test_replace_preserves_position_and_delete_returns_station(self):
        first = self.station()
        second = self.station(youtube_id="lmnopqrstuv", name="Second")
        self.store.add(first)
        self.store.add(second)
        renamed = first.with_name("Renamed", now="2026-08-18T19:00:00Z")

        self.store.replace(renamed)
        deleted = self.store.delete(second.youtube_id)

        self.assertEqual(self.store.list(), [renamed])
        self.assertEqual(deleted, second)

    def test_version_one_registry_reads_back_with_no_play_history(self):
        self.paths.ensure_data_dirs()
        legacy = self.station().to_dict()
        legacy.pop("last_played_at")
        self.paths.registry.write_text(
            json.dumps({"schema_version": 1, "stations": [legacy]}),
            encoding="utf-8",
        )

        stations = self.store.list()

        self.assertEqual([item.name for item in stations], ["TES Morrowind Lo-Fi"])
        self.assertIsNone(stations[0].last_played_at)

    def test_the_next_mutation_rewrites_a_version_one_registry_as_version_two(self):
        self.paths.ensure_data_dirs()
        legacy = self.station().to_dict()
        legacy.pop("last_played_at")
        self.paths.registry.write_text(
            json.dumps({"schema_version": 1, "stations": [legacy]}),
            encoding="utf-8",
        )

        self.store.add(self.station(youtube_id="lmnopqrstuv", name="Claude FM"))

        payload = json.loads(self.paths.registry.read_text(encoding="utf-8"))
        self.assertEqual(payload["schema_version"], 2)
        self.assertTrue(all("last_played_at" in record for record in payload["stations"]))

    def test_a_played_station_survives_a_registry_round_trip(self):
        played = self.station().with_last_played(now="2026-08-21T09:00:00Z")

        self.store.add(played)

        self.assertEqual(self.store.list(), [played])
        self.assertEqual(self.store.list()[0].last_played_at, "2026-08-21T09:00:00Z")

    def test_unknown_schema_is_rejected(self):
        self.paths.ensure_data_dirs()
        self.paths.registry.write_text(
            json.dumps({"schema_version": 99, "stations": []}),
            encoding="utf-8",
        )

        with self.assertRaises(StorageError):
            self.store.list()

    def test_audio_path_rejects_parent_traversal_and_nested_names(self):
        self.paths.ensure_data_dirs()

        for unsafe in ("../outside.webm", "nested/file.webm", "/tmp/file.webm"):
            with self.subTest(unsafe=unsafe), self.assertRaises(UnsafePathError):
                self.paths.resolve_audio(unsafe)

        self.assertEqual(
            self.paths.resolve_audio("abcdefghijk.webm"),
            self.paths.audio_dir / "abcdefghijk.webm",
        )

    def test_operation_lock_is_reentrant_for_sequential_callers(self):
        with operation_lock(self.paths):
            self.assertTrue(self.paths.lock_file.exists())

    def test_store_mutation_can_run_inside_operation_lock(self):
        completed = threading.Event()

        def mutate() -> None:
            with operation_lock(self.paths):
                self.store.add(self.station())
            completed.set()

        worker = threading.Thread(target=mutate, daemon=True)
        worker.start()
        worker.join(timeout=1.0)

        self.assertTrue(completed.is_set(), "nested operation lock deadlocked")
        self.assertEqual(self.store.list(), [self.station()])
        with operation_lock(self.paths):
            self.assertTrue(self.paths.lock_file.exists())


class RuntimeStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.paths = AppPaths.for_test(Path(self.tempdir.name))
        self.store = RuntimeStore(self.paths)

    def test_runtime_state_round_trip_and_clear(self):
        state = RuntimeState(
            youtube_id="abcdefghijk",
            station_name="Morrowind",
            kind="downloaded",
            pid=123,
            socket_path=str(self.paths.socket),
            started_at="2026-08-18T18:00:00Z",
            state="starting",
        )

        self.store.write(state)
        self.assertEqual(self.store.read(), state)
        self.store.clear()
        self.assertIsNone(self.store.read())


class StationValidationTests(unittest.TestCase):
    def test_station_name_rejects_empty_and_control_characters(self):
        for name in ("", "   ", "bad\nname", "bad\tname"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                StorageTests.station(name=name)

    def test_live_station_has_no_audio_filename(self):
        station = Station.live(
            youtube_id="abcdefghijk",
            name="Claude FM",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            live_status="is_live",
            source_title="Claude FM",
            now="2026-08-18T18:00:00Z",
        )

        self.assertEqual(station.kind, "live")
        self.assertIsNone(station.audio_filename)


if __name__ == "__main__":
    unittest.main()
