import json
import socket
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tests.fakes import write_executable
from traumajunkee_radio.errors import DependencyError, NotFoundError, PlayerError
from traumajunkee_radio.models import RuntimeState, Station
from traumajunkee_radio.paths import AppPaths
from traumajunkee_radio.player import MpvClient, PlayerController
from traumajunkee_radio.storage import RuntimeStore


class FakeMpvClient:
    def __init__(self) -> None:
        self.commands: list[list[object]] = []
        self.paused = False
        self.available = True

    def command(self, command: list[object]) -> object:
        if not self.available:
            raise PlayerError("fake player unavailable")
        self.commands.append(command)
        if command[:2] == ["get_property", "pause"]:
            return self.paused
        if command[:2] == ["set_property", "pause"]:
            self.paused = bool(command[2])
        return None


class FakeProcess:
    def __init__(self, *, pid: int = 321, returncode: int | None = None) -> None:
        self.pid = pid
        self.returncode = returncode
        self.terminated = False

    def poll(self) -> int | None:
        return self.returncode

    def terminate(self) -> None:
        self.terminated = True
        self.returncode = -15

    def kill(self) -> None:
        self.returncode = -9

    def wait(self, timeout: float | None = None) -> int:
        return self.returncode or 0


class FakePopen:
    def __init__(self, process: FakeProcess | None = None) -> None:
        self.process = process or FakeProcess()
        self.calls: list[tuple[list[str], dict[str, object]]] = []

    def __call__(self, command: list[str], **kwargs: object) -> FakeProcess:
        self.calls.append((command, kwargs))
        return self.process


class FakeSocket:
    def __init__(self, response: bytes) -> None:
        self.response = response
        self.sent = b""
        self.connected_to: str | None = None

    def settimeout(self, timeout: float) -> None:
        self.timeout = timeout

    def connect(self, path: str) -> None:
        self.connected_to = path

    def sendall(self, payload: bytes) -> None:
        self.sent = payload

    def recv(self, size: int) -> bytes:
        response, self.response = self.response, b""
        return response

    def close(self) -> None:
        pass


class MpvClientTests(unittest.TestCase):
    def test_command_matches_reply_by_request_id_while_ignoring_events(self):
        fake_socket = FakeSocket(
            b'{"error":"success","data":"wrong reply","request_id":999}\n'
            b'{"event":"start-file","playlist_entry_id":1}\n'
            b'{"error":"success","data":false,"request_id":1}\n'
        )
        with patch("traumajunkee_radio.player.socket.socket", return_value=fake_socket):
            result = MpvClient(Path("/tmp/traumajunkee-radio.sock")).command(
                ["get_property", "pause"]
            )

        self.assertFalse(result)
        self.assertEqual(fake_socket.connected_to, "/tmp/traumajunkee-radio.sock")
        self.assertEqual(
            json.loads(fake_socket.sent.decode("utf-8")),
            {"command": ["get_property", "pause"], "request_id": 1},
        )
        self.assertTrue(fake_socket.sent.endswith(b"\n"))


class PlayerControllerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.root = Path(self.tempdir.name)
        self.paths = AppPaths.for_test(self.root)
        self.runtime_store = RuntimeStore(self.paths)
        self.fake_mpv = write_executable(self.root / "mpv", "#!/bin/sh\nexit 0\n")
        self.client = FakeMpvClient()
        self.popen = FakePopen()
        self.controller = PlayerController(
            self.paths,
            runtime_store=self.runtime_store,
            executable=str(self.fake_mpv),
            startup_timeout=0.2,
            clock=lambda: "2026-08-18T18:00:00Z",
            client_factory=lambda _path: self.client,
            popen_factory=self.popen,
        )
        self.downloaded = Station.downloaded(
            youtube_id="abcdefghijk",
            name="Morrowind Lo-Fi",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            audio_filename="abcdefghijk.webm",
            source_title="Morrowind",
            now="2026-08-18T17:00:00Z",
        )
        self.live = Station.live(
            youtube_id="lmnopqrstuv",
            name="Claude FM",
            canonical_url="https://www.youtube.com/watch?v=lmnopqrstuv",
            live_status="is_live",
            source_title="Claude FM",
            now="2026-08-18T17:00:00Z",
        )

    def test_local_command_loops_resumes_and_uses_private_paths(self):
        media = self.paths.audio_dir / "abcdefghijk.webm"

        args = self.controller.build_command(self.downloaded, media)

        self.assertIn("--no-video", args)
        self.assertIn("--loop-file=inf", args)
        self.assertIn("--save-position-on-quit=yes", args)
        self.assertIn(f"--input-ipc-server={self.paths.socket}", args)
        self.assertIn(f"--watch-later-directory={self.paths.watch_later_dir}", args)
        self.assertIn("--force-media-title=Morrowind Lo-Fi", args)
        self.assertEqual(args[-1], str(media))

    def test_live_command_uses_audio_only_ytdl_without_looping(self):
        args = self.controller.build_command(self.live, self.live.canonical_url)

        self.assertIn("--ytdl-format=bestaudio/best", args)
        self.assertNotIn("--loop-file=inf", args)
        self.assertNotIn("--save-position-on-quit=yes", args)
        self.assertEqual(args[-1], self.live.canonical_url)

    def test_start_detaches_and_ipc_controls_playback(self):
        status = self.controller.start(self.downloaded, self.paths.audio_dir / "abcdefghijk.webm")

        _, launch_options = self.popen.calls[0]
        self.assertTrue(launch_options["start_new_session"])
        self.assertTrue(launch_options["close_fds"])
        self.assertEqual(launch_options["stdin"], subprocess.DEVNULL)
        self.assertEqual(status.state, "playing")
        self.assertEqual(status.station_name, "Morrowind Lo-Fi")
        self.assertEqual(self.controller.status().state, "playing")

        self.assertEqual(self.controller.pause().state, "paused")
        self.assertEqual(self.controller.status().state, "paused")
        self.assertEqual(self.controller.resume().state, "playing")

        stopped = self.controller.stop()
        self.assertEqual(stopped.state, "stopped")
        self.assertIn(["quit"], self.client.commands)
        self.assertIsNone(self.runtime_store.read())

    def test_restart_seeks_to_the_start_and_resumes(self):
        self.runtime_store.write(
            RuntimeState(
                youtube_id=self.downloaded.youtube_id,
                station_name=self.downloaded.name,
                kind="downloaded",
                pid=321,
                socket_path=str(self.paths.socket),
                started_at="2026-08-18T18:00:00Z",
                state="paused",
            )
        )
        self.client.paused = True

        status = self.controller.restart()

        self.assertEqual(self.client.commands[0], ["seek", 0, "absolute"])
        self.assertEqual(self.client.commands[1], ["set_property", "pause", False])
        self.assertEqual(status.state, "playing")
        self.assertFalse(status.paused)
        self.assertEqual(self.runtime_store.read().state, "playing")

    def test_restart_refuses_a_live_station_without_touching_the_player(self):
        self.runtime_store.write(
            RuntimeState(
                youtube_id=self.live.youtube_id,
                station_name=self.live.name,
                kind="live",
                pid=321,
                socket_path=str(self.paths.socket),
                started_at="2026-08-18T18:00:00Z",
                state="playing",
            )
        )

        with self.assertRaises(PlayerError):
            self.controller.restart()

        self.assertEqual(self.client.commands, [])

    def test_restart_without_an_active_player_is_not_found(self):
        with self.assertRaises(NotFoundError):
            self.controller.restart()

    def test_stop_is_idempotent(self):
        self.assertEqual(self.controller.stop().state, "stopped")
        self.assertEqual(self.controller.stop().state, "stopped")

    def test_stop_does_not_wait_for_stale_socket_after_process_exits(self):
        self.paths.ensure_cache_dir()
        self.paths.socket.write_text("stale", encoding="utf-8")
        self.runtime_store.write(
            RuntimeState(
                youtube_id="abcdefghijk",
                station_name="Morrowind Lo-Fi",
                kind="downloaded",
                pid=999_999,
                socket_path=str(self.paths.socket),
                started_at="2026-08-18T18:00:00Z",
                state="playing",
            )
        )

        with (
            patch("traumajunkee_radio.player.time.monotonic", side_effect=[100.0, 100.0, 105.0]),
            patch("traumajunkee_radio.player.time.sleep") as sleep,
        ):
            status = self.controller.stop()

        self.assertEqual(status.state, "stopped")
        sleep.assert_not_called()
        self.assertIsNone(self.runtime_store.read())
        self.assertFalse(self.paths.socket.exists())

    def test_status_cleans_stale_runtime_state_and_socket(self):
        self.paths.ensure_cache_dir()
        self.paths.socket.write_text("stale", encoding="utf-8")
        self.runtime_store.write(
            RuntimeState(
                youtube_id="abcdefghijk",
                station_name="Morrowind Lo-Fi",
                kind="downloaded",
                pid=999_999,
                socket_path=str(self.paths.socket),
                started_at="2026-08-18T18:00:00Z",
                state="playing",
            )
        )
        self.client.available = False

        status = self.controller.status()

        self.assertEqual(status.state, "stopped")
        self.assertIsNone(self.runtime_store.read())
        self.assertFalse(self.paths.socket.exists())

    def test_missing_executable_names_homebrew_formula(self):
        controller = PlayerController(
            self.paths,
            executable=str(self.root / "missing"),
            startup_timeout=0.1,
            client_factory=lambda _path: self.client,
            popen_factory=self.popen,
        )

        with self.assertRaisesRegex(DependencyError, "brew install mpv"):
            controller.start(self.downloaded, self.paths.audio_dir / "abcdefghijk.webm")

    def test_failed_start_does_not_retain_runtime_state(self):
        failed_process = FakeProcess(returncode=2)
        controller = PlayerController(
            self.paths,
            runtime_store=self.runtime_store,
            executable=str(self.fake_mpv),
            startup_timeout=0.1,
            client_factory=lambda _path: self.client,
            popen_factory=FakePopen(failed_process),
        )

        with self.assertRaises(PlayerError):
            controller.start(self.downloaded, self.paths.audio_dir / "abcdefghijk.webm")

        self.assertIsNone(self.runtime_store.read())
        self.assertFalse(self.paths.socket.exists())


if __name__ == "__main__":
    unittest.main()
