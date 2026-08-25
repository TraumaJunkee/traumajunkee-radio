from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import time
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Callable

from .errors import DependencyError, NotFoundError, PlayerError
from .models import PlaybackStatus, RuntimeState, Station
from .paths import AppPaths
from .storage import RuntimeStore


def utc_now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


class MpvClient:
    def __init__(self, socket_path: Path, *, timeout: float = 1.0):
        self.socket_path = socket_path
        self.timeout = timeout

    def command(self, command: list[object]) -> object:
        request_id = 1
        payload = (
            json.dumps(
                {"command": command, "request_id": request_id},
                separators=(",", ":"),
            ).encode("utf-8")
            + b"\n"
        )
        client = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        client.settimeout(self.timeout)
        try:
            client.connect(str(self.socket_path))
            client.sendall(payload)
            buffer = b""
            while True:
                while b"\n" not in buffer:
                    chunk = client.recv(4096)
                    if not chunk:
                        raise PlayerError(
                            "The background player closed before returning a control response"
                        )
                    buffer += chunk
                response, buffer = buffer.split(b"\n", 1)
                if not response.strip():
                    continue
                try:
                    decoded = json.loads(response.decode("utf-8"))
                except (UnicodeDecodeError, json.JSONDecodeError) as error:
                    raise PlayerError(
                        "The background player returned an invalid control response"
                    ) from error
                if not isinstance(decoded, dict):
                    raise PlayerError("The background player returned an invalid control response")
                if decoded.get("request_id") != request_id:
                    continue
                if decoded.get("error") != "success":
                    detail = decoded.get("error", "unknown error")
                    raise PlayerError(f"The background player rejected a control command: {detail}")
                return decoded.get("data")
        except (OSError, TimeoutError) as error:
            raise PlayerError(f"Could not contact the background player: {error}") from error
        finally:
            client.close()


class PlayerController:
    def __init__(
        self,
        paths: AppPaths,
        *,
        runtime_store: RuntimeStore | None = None,
        executable: str = "mpv",
        startup_timeout: float = 8.0,
        stop_timeout: float = 5.0,
        clock: Callable[[], str] = utc_now,
        client_factory: Callable[[Path], MpvClient] = MpvClient,
        popen_factory: Callable[..., subprocess.Popen[bytes]] = subprocess.Popen,
    ):
        self.paths = paths
        self.runtime_store = runtime_store or RuntimeStore(paths)
        self.executable = executable
        self.startup_timeout = startup_timeout
        self.stop_timeout = stop_timeout
        self.clock = clock
        self.client_factory = client_factory
        self.popen_factory = popen_factory

    def _resolved_executable(self) -> str:
        if os.sep in self.executable:
            candidate = Path(self.executable)
            resolved = str(candidate) if candidate.is_file() and os.access(candidate, os.X_OK) else None
        else:
            resolved = shutil.which(self.executable)
        if not resolved:
            raise DependencyError("mpv is required but was not found. Install it with: brew install mpv")
        return resolved

    def build_command(self, station: Station, media: Path | str) -> list[str]:
        command = [
            self._resolved_executable(),
            "--no-video",
            "--audio-display=no",
            "--terminal=no",
            "--input-terminal=no",
            f"--input-ipc-server={self.paths.socket}",
            f"--config-dir={self.paths.mpv_dir}",
            f"--watch-later-directory={self.paths.watch_later_dir}",
            f"--force-media-title={station.name}",
            "--input-media-keys=yes",
            "--macos-app-activation-policy=accessory",
        ]
        if station.kind == "downloaded":
            command.extend(
                [
                    "--loop-file=inf",
                    "--save-position-on-quit=yes",
                    "--resume-playback=yes",
                ]
            )
        else:
            command.extend(["--ytdl-format=bestaudio/best", "--resume-playback=no"])
        command.append(str(media))
        return command

    def _client(self) -> MpvClient:
        return self.client_factory(self.paths.socket)

    def _clear_stale_state(self) -> None:
        self.runtime_store.clear()
        self.paths.socket.unlink(missing_ok=True)

    def status(self) -> PlaybackStatus:
        runtime = self.runtime_store.read()
        if runtime is None:
            return PlaybackStatus.stopped()
        try:
            paused = bool(self._client().command(["get_property", "pause"]))
        except PlayerError:
            self._clear_stale_state()
            return PlaybackStatus.stopped()
        return PlaybackStatus.from_runtime(runtime, paused=paused)

    def start(self, station: Station, media: Path | str) -> PlaybackStatus:
        if self.status().state != "stopped":
            self.stop()
        self.paths.ensure_playback_dirs()
        self.paths.socket.unlink(missing_ok=True)
        command = self.build_command(station, media)
        try:
            with self.paths.log.open("ab") as log_handle:
                process = self.popen_factory(
                    command,
                    stdin=subprocess.DEVNULL,
                    stdout=log_handle,
                    stderr=log_handle,
                    start_new_session=True,
                    close_fds=True,
                )
        except OSError as error:
            self._clear_stale_state()
            raise PlayerError(f"Could not start mpv: {error}") from error

        runtime = RuntimeState(
            youtube_id=station.youtube_id,
            station_name=station.name,
            kind=station.kind,
            pid=process.pid,
            socket_path=str(self.paths.socket),
            started_at=self.clock(),
            state="starting",
        )
        self.runtime_store.write(runtime)
        deadline = time.monotonic() + self.startup_timeout
        while time.monotonic() < deadline:
            if process.poll() is not None:
                self._clear_stale_state()
                raise PlayerError(
                    f"mpv exited before playback started. See the log at {self.paths.log}"
                )
            try:
                paused = bool(self._client().command(["get_property", "pause"]))
            except PlayerError:
                time.sleep(0.05)
                continue
            running = replace(runtime, state="paused" if paused else "playing")
            self.runtime_store.write(running)
            return PlaybackStatus.from_runtime(running, paused=paused)

        process.terminate()
        try:
            process.wait(timeout=1.0)
        except subprocess.TimeoutExpired:
            process.kill()
        self._clear_stale_state()
        raise PlayerError(f"mpv did not create its control socket. See the log at {self.paths.log}")

    def _active_runtime(self) -> RuntimeState:
        runtime = self.runtime_store.read()
        if runtime is None:
            raise NotFoundError("No traumajunkee-radio station is currently playing")
        return runtime

    def pause(self) -> PlaybackStatus:
        runtime = self._active_runtime()
        self._client().command(["set_property", "pause", True])
        updated = replace(runtime, state="paused")
        self.runtime_store.write(updated)
        return PlaybackStatus.from_runtime(updated, paused=True)

    def resume(self) -> PlaybackStatus:
        runtime = self._active_runtime()
        self._client().command(["set_property", "pause", False])
        updated = replace(runtime, state="playing")
        self.runtime_store.write(updated)
        return PlaybackStatus.from_runtime(updated, paused=False)

    def restart(self) -> PlaybackStatus:
        runtime = self._active_runtime()
        if runtime.kind == "live":
            raise PlayerError("A live station cannot start over")
        client = self._client()
        client.command(["seek", 0, "absolute"])
        client.command(["set_property", "pause", False])
        updated = replace(runtime, state="playing")
        self.runtime_store.write(updated)
        return PlaybackStatus.from_runtime(updated, paused=False)

    def _process_matches_socket(self, runtime: RuntimeState) -> bool:
        try:
            result = subprocess.run(
                ["ps", "-p", str(runtime.pid), "-o", "command="],
                check=False,
                capture_output=True,
                text=True,
                encoding="utf-8",
            )
        except OSError:
            return False
        return result.returncode == 0 and f"--input-ipc-server={self.paths.socket}" in result.stdout

    def stop(self) -> PlaybackStatus:
        runtime = self.runtime_store.read()
        if runtime is None:
            self.paths.socket.unlink(missing_ok=True)
            return PlaybackStatus.stopped()
        try:
            self._client().command(["quit"])
        except PlayerError:
            if self._process_matches_socket(runtime):
                try:
                    os.kill(runtime.pid, signal.SIGTERM)
                except ProcessLookupError:
                    pass
                except OSError as error:
                    raise PlayerError(f"Could not stop the background player: {error}") from error
        deadline = time.monotonic() + self.stop_timeout
        process_running = self._process_matches_socket(runtime)
        while process_running and time.monotonic() < deadline:
            time.sleep(0.05)
            process_running = self._process_matches_socket(runtime)
        if process_running:
            try:
                os.kill(runtime.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            except OSError as error:
                raise PlayerError(f"Could not stop the background player: {error}") from error
        self._clear_stale_state()
        return PlaybackStatus.stopped()
