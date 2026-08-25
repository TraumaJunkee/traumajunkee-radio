import tempfile
import unittest
from pathlib import Path

from traumajunkee_radio.app import AddResult, PlayResult, RadioService
from traumajunkee_radio.errors import (
    AmbiguousMatchError,
    DuplicateStationError,
    NotFoundError,
    PlayerError,
    ReplayProcessingError,
    UpcomingStreamError,
)
from traumajunkee_radio.models import PlaybackStatus, Station
from traumajunkee_radio.paths import AppPaths
from traumajunkee_radio.storage import StationStore
from traumajunkee_radio.youtube import SourceInfo


class FakeYouTubeClient:
    def __init__(self, paths: AppPaths) -> None:
        self.paths = paths
        self.sources: dict[str, SourceInfo] = {}
        self.download_calls: list[SourceInfo] = []

    def set_source(self, url: str, *, youtube_id: str, status: str, title: str) -> SourceInfo:
        source = SourceInfo(
            youtube_id=youtube_id,
            canonical_url=f"https://www.youtube.com/watch?v={youtube_id}",
            title=title,
            live_status=status,
        )
        self.sources[url] = source
        self.sources[source.canonical_url] = source
        return source

    def inspect(self, url: str) -> SourceInfo:
        return self.sources[url]

    def download(self, source: SourceInfo, audio_dir: Path) -> str:
        self.download_calls.append(source)
        audio_dir.mkdir(parents=True, exist_ok=True)
        filename = f"{source.youtube_id}.webm"
        (audio_dir / filename).write_bytes(b"audio")
        return filename


class FakePlayer:
    def __init__(self) -> None:
        self.current = PlaybackStatus.stopped()
        self.events: list[str] = []
        self.start_error: Exception | None = None
        self.restart_error: Exception | None = None

    def start(self, station: Station, media: Path | str) -> PlaybackStatus:
        self.events.append(f"start:{station.name}")
        if self.start_error:
            raise self.start_error
        self.current = PlaybackStatus(
            state="playing",
            youtube_id=station.youtube_id,
            station_name=station.name,
            kind=station.kind,
            paused=False,
            started_at="2026-08-18T18:00:00Z",
        )
        return self.current

    def stop(self) -> PlaybackStatus:
        self.events.append("stop")
        self.current = PlaybackStatus.stopped()
        return self.current

    def pause(self) -> PlaybackStatus:
        self.events.append("pause")
        self.current = PlaybackStatus(
            state="paused",
            youtube_id=self.current.youtube_id,
            station_name=self.current.station_name,
            kind=self.current.kind,
            paused=True,
            started_at=self.current.started_at,
        )
        return self.current

    def resume(self) -> PlaybackStatus:
        self.events.append("resume")
        self.current = PlaybackStatus(
            state="playing",
            youtube_id=self.current.youtube_id,
            station_name=self.current.station_name,
            kind=self.current.kind,
            paused=False,
            started_at=self.current.started_at,
        )
        return self.current

    def restart(self) -> PlaybackStatus:
        self.events.append("restart")
        if self.restart_error:
            raise self.restart_error
        self.current = PlaybackStatus(
            state="playing",
            youtube_id=self.current.youtube_id,
            station_name=self.current.station_name,
            kind=self.current.kind,
            paused=False,
            started_at=self.current.started_at,
        )
        return self.current

    def status(self) -> PlaybackStatus:
        return self.current


class RadioServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.paths = AppPaths.for_test(Path(self.tempdir.name))
        self.store = StationStore(self.paths)
        self.youtube = FakeYouTubeClient(self.paths)
        self.player = FakePlayer()
        self.clock_values = iter(
            f"2026-08-18T18:{minute:02d}:00Z" for minute in range(60)
        )
        self.service = RadioService(
            self.paths,
            store=self.store,
            youtube=self.youtube,
            player=self.player,
            clock=lambda: next(self.clock_values),
        )
        self.video_url = "https://youtu.be/abcdefghijk?si=tracking"
        self.live_url = "https://www.youtube.com/live/lmnopqrstuv"
        self.youtube.set_source(
            self.video_url,
            youtube_id="abcdefghijk",
            status="not_live",
            title="Morrowind original",
        )
        self.youtube.set_source(
            self.live_url,
            youtube_id="lmnopqrstuv",
            status="is_live",
            title="Claude FM original",
        )

    def add_video(self, name: str = "Morrowind Lo-Fi") -> Station:
        return self.service.add(self.video_url, name).station

    def add_live(self, name: str = "Claude FM") -> Station:
        return self.service.add(self.live_url, name).station

    def test_add_downloaded_station_commits_after_download(self):
        result = self.service.add(self.video_url, "Morrowind Lo-Fi")

        self.assertIsInstance(result, AddResult)
        self.assertTrue(result.created)
        self.assertEqual(result.station.kind, "downloaded")
        self.assertEqual(result.station.audio_filename, "abcdefghijk.webm")
        self.assertEqual(self.store.find_by_youtube_id("abcdefghijk"), result.station)
        self.assertTrue(self.paths.resolve_audio("abcdefghijk.webm").is_file())

    def test_add_live_station_does_not_download(self):
        result = self.service.add(self.live_url, "Claude FM")

        self.assertEqual(result.station.kind, "live")
        self.assertEqual(result.station.live_status, "is_live")
        self.assertEqual(self.youtube.download_calls, [])

    def test_duplicate_id_does_not_download_twice(self):
        existing = self.add_video()
        duplicate_url = "https://www.youtube.com/watch?v=abcdefghijk&list=PL123"
        self.youtube.sources[duplicate_url] = self.youtube.sources[self.video_url]

        with self.assertRaises(DuplicateStationError) as caught:
            self.service.add(duplicate_url, "Another name")

        self.assertEqual(caught.exception.station, existing)
        self.assertEqual(len(self.youtube.download_calls), 1)

    def test_live_station_becomes_downloaded_when_replay_is_ready(self):
        live = self.add_live()
        ready = SourceInfo(
            youtube_id=live.youtube_id,
            canonical_url=live.canonical_url,
            title=live.source_title,
            live_status="was_live",
        )
        self.youtube.sources[live.canonical_url] = ready

        result = self.service.play("Claude FM")

        self.assertIsInstance(result, PlayResult)
        self.assertTrue(result.downloaded_now)
        converted = self.store.find_by_youtube_id(live.youtube_id)
        self.assertEqual(converted.kind, "downloaded")
        self.assertEqual(converted.created_at, live.created_at)
        self.assertEqual(self.player.events[-2:], ["stop", "start:Claude FM"])

    def test_upcoming_and_processing_live_streams_do_not_start(self):
        for status, error_type in (
            ("is_upcoming", UpcomingStreamError),
            ("post_live", ReplayProcessingError),
        ):
            with self.subTest(status=status):
                self.store = StationStore(AppPaths.for_test(Path(self.tempdir.name) / status))
                paths = self.store.paths
                youtube = FakeYouTubeClient(paths)
                player = FakePlayer()
                source = youtube.set_source(
                    self.live_url,
                    youtube_id="lmnopqrstuv",
                    status=status,
                    title="Scheduled",
                )
                service = RadioService(paths, store=self.store, youtube=youtube, player=player)
                service.add(self.live_url, "Scheduled")
                youtube.sources[source.canonical_url] = source

                with self.assertRaises(error_type):
                    service.play("Scheduled")
                self.assertEqual(player.events, [])

    def test_missing_downloaded_audio_is_recovered(self):
        station = self.add_video()
        self.paths.resolve_audio(station.audio_filename).unlink()

        result = self.service.play("Morrowind")

        self.assertTrue(result.downloaded_now)
        self.assertEqual(len(self.youtube.download_calls), 2)
        self.assertTrue(self.paths.resolve_audio(station.audio_filename).is_file())

    def test_switch_stops_current_station_before_starting_next(self):
        self.add_video("First")
        self.add_live("Second")

        self.service.play("First")
        self.service.play("Second")

        self.assertEqual(self.player.events[-2:], ["stop", "start:Second"])

    def test_rename_and_delete_manage_metadata_and_audio(self):
        station = self.add_video()

        renamed = self.service.rename("morrowind", "TES Radio")
        deleted = self.service.delete("TES Radio")

        self.assertEqual(renamed.name, "TES Radio")
        self.assertEqual(deleted.youtube_id, station.youtube_id)
        self.assertEqual(self.store.list(), [])
        self.assertFalse(self.paths.resolve_audio(station.audio_filename).exists())

    def test_delete_active_station_stops_before_removal(self):
        station = self.add_video()
        self.service.play(station.name)
        self.player.events.clear()

        self.service.delete(station.name)

        self.assertEqual(self.player.events, ["stop"])

    def test_query_errors_preserve_candidates(self):
        self.add_video("Morrowind Lo-Fi")
        other_url = "https://youtu.be/123456789ab"
        self.youtube.set_source(
            other_url,
            youtube_id="123456789ab",
            status="not_live",
            title="Ambience",
        )
        self.service.add(other_url, "Morrowind Ambience")

        with self.assertRaises(AmbiguousMatchError) as caught:
            self.service.resolve("morrowind")
        self.assertEqual(len(caught.exception.candidates), 2)
        with self.assertRaises(NotFoundError):
            self.service.resolve("jazz")

    def test_playback_controls_delegate_to_player(self):
        self.assertEqual(self.service.status().state, "stopped")
        self.service.pause()
        self.service.resume()
        self.service.restart()
        self.service.stop()
        self.assertEqual(self.player.events, ["pause", "resume", "restart", "stop"])

    def test_play_records_when_the_station_last_played(self):
        station = self.add_video()
        self.assertIsNone(station.last_played_at)

        result = self.service.play("Morrowind Lo-Fi")

        self.assertIsNotNone(result.station.last_played_at)
        stored = self.store.find_by_youtube_id(station.youtube_id)
        self.assertEqual(stored.last_played_at, result.station.last_played_at)

    def test_a_failed_start_leaves_the_play_history_untouched(self):
        station = self.add_video()
        self.player.start_error = PlayerError("mpv exited before playback started")

        with self.assertRaises(PlayerError):
            self.service.play("Morrowind Lo-Fi")

        self.assertIsNone(self.store.find_by_youtube_id(station.youtube_id).last_played_at)

    def test_replaying_moves_the_timestamp_forward_without_touching_updated_at(self):
        station = self.add_video()
        first = self.service.play("Morrowind Lo-Fi").station
        second = self.service.play("Morrowind Lo-Fi").station

        self.assertLess(first.last_played_at, second.last_played_at)
        self.assertEqual(second.updated_at, station.updated_at)

    def test_rename_does_not_disturb_the_play_history(self):
        self.add_video()
        played = self.service.play("Morrowind Lo-Fi").station

        renamed = self.service.rename("Morrowind Lo-Fi", "TES Radio")

        self.assertEqual(renamed.last_played_at, played.last_played_at)
        self.assertNotEqual(renamed.updated_at, played.updated_at)

    def test_search_returns_every_match_without_playing(self):
        self.add_video()
        self.add_live()

        self.assertEqual([item.name for item in self.service.search("morrow")], ["Morrowind Lo-Fi"])
        self.assertEqual(self.service.search("nothing here"), [])
        self.assertEqual(self.service.search("Morrowind Lo-Fi", exact=True)[0].name, "Morrowind Lo-Fi")
        self.assertEqual(self.player.events, [])


if __name__ == "__main__":
    unittest.main()
