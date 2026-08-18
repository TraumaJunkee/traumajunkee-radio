import json
import tempfile
import unittest
from pathlib import Path

from tests.fakes import python_executable, write_executable
from traumajunkee_radio.errors import DependencyError, UnsupportedSourceError, YouTubeError
from traumajunkee_radio.paths import AppPaths
from traumajunkee_radio.youtube import SourceInfo, YouTubeClient


class YouTubeClientTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tempdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tempdir.cleanup)
        self.root = Path(self.tempdir.name)
        self.paths = AppPaths.for_test(self.root)
        self.paths.ensure_data_dirs()
        self.metadata_path = self.root / "metadata.json"
        self.invocations_path = self.root / "invocations.jsonl"
        self.metadata = {
            "id": "abcdefghijk",
            "extractor_key": "Youtube",
            "title": "Original title",
            "live_status": "not_live",
            "ext": "webm",
        }
        self.write_metadata()
        self.executable = self.make_fake_ytdlp()
        self.client = YouTubeClient(executable=str(self.executable))

    def write_metadata(self) -> None:
        self.metadata_path.write_text(json.dumps(self.metadata), encoding="utf-8")

    def make_fake_ytdlp(self, *, exit_code: int = 0, stderr: str = "") -> Path:
        return write_executable(
            self.root / "yt-dlp",
            python_executable(
                f"""
import json
import pathlib
import sys

metadata_path = pathlib.Path({str(self.metadata_path)!r})
invocations_path = pathlib.Path({str(self.invocations_path)!r})
with invocations_path.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps(sys.argv[1:]) + "\\n")
if {exit_code}:
    print({stderr!r}, file=sys.stderr)
    raise SystemExit({exit_code})
metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
if "--dump-single-json" in sys.argv:
    print(json.dumps(metadata))
    raise SystemExit(0)
audio_dir = pathlib.Path(sys.argv[sys.argv.index("--paths") + 1])
audio_dir.mkdir(parents=True, exist_ok=True)
completed = audio_dir / f"{{metadata['id']}}.{{metadata.get('ext', 'webm')}}"
completed.write_bytes(b"audio")
print(completed)
"""
            ),
        )

    def invocations(self) -> list[list[str]]:
        if not self.invocations_path.exists():
            return []
        return [
            json.loads(line)
            for line in self.invocations_path.read_text(encoding="utf-8").splitlines()
        ]

    def test_inspect_canonicalizes_short_url_with_tracking(self):
        submitted = "https://youtu.be/abcdefghijk?si=tracking"

        source = self.client.inspect(submitted)

        self.assertEqual(
            source,
            SourceInfo(
                youtube_id="abcdefghijk",
                canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
                title="Original title",
                live_status="not_live",
            ),
        )
        invocation = self.invocations()[0]
        self.assertIn("--no-playlist", invocation)
        self.assertEqual(invocation[-2:], ["--", submitted])

    def test_inspect_preserves_supported_live_states(self):
        for status in ("is_live", "is_upcoming", "post_live", "was_live", "not_live"):
            with self.subTest(status=status):
                self.metadata["live_status"] = status
                self.write_metadata()
                self.assertEqual(self.client.inspect("https://youtu.be/abcdefghijk").live_status, status)

    def test_inspect_rejects_non_youtube_extractor(self):
        self.metadata["extractor_key"] = "Generic"
        self.write_metadata()

        with self.assertRaisesRegex(UnsupportedSourceError, "single YouTube"):
            self.client.inspect("https://example.com/video")

    def test_inspect_rejects_invalid_id_and_unknown_live_status(self):
        for field, value in (("id", "too-short"), ("live_status", "mystery")):
            with self.subTest(field=field):
                self.metadata = {
                    "id": "abcdefghijk",
                    "extractor_key": "Youtube",
                    "title": "Original title",
                    "live_status": "not_live",
                    field: value,
                }
                self.write_metadata()
                with self.assertRaises(UnsupportedSourceError):
                    self.client.inspect("https://youtu.be/abcdefghijk")

    def test_failed_yt_dlp_surfaces_concise_stderr(self):
        executable = self.make_fake_ytdlp(exit_code=2, stderr="Video unavailable")

        with self.assertRaisesRegex(YouTubeError, "Video unavailable"):
            YouTubeClient(executable=str(executable)).inspect("https://youtu.be/abcdefghijk")

    def test_missing_executable_names_homebrew_formula(self):
        with self.assertRaisesRegex(DependencyError, "brew install yt-dlp"):
            YouTubeClient(executable=str(self.root / "missing")).inspect(
                "https://youtu.be/abcdefghijk"
            )

    def test_download_keeps_original_extension_without_transcoding(self):
        source = self.client.inspect("https://youtu.be/abcdefghijk")

        filename = self.client.download(source, self.paths.audio_dir)

        self.assertEqual(filename, "abcdefghijk.webm")
        self.assertEqual((self.paths.audio_dir / filename).read_bytes(), b"audio")
        invocation = self.invocations()[-1]
        self.assertIn("bestaudio", invocation)
        self.assertNotIn("--extract-audio", invocation)
        self.assertNotIn("--audio-format", invocation)
        self.assertEqual(invocation[-2:], ["--", source.canonical_url])

    def test_download_retries_403_with_token_free_embedded_client(self):
        executable = write_executable(
            self.root / "retry-yt-dlp",
            python_executable(
                f"""
import json
import pathlib
import sys

invocations_path = pathlib.Path({str(self.invocations_path)!r})
with invocations_path.open("a", encoding="utf-8") as handle:
    handle.write(json.dumps(sys.argv[1:]) + "\\n")
if "youtube:player_client=web_embedded" not in sys.argv:
    print("ERROR: unable to download video data: HTTP Error 403: Forbidden", file=sys.stderr)
    raise SystemExit(1)
audio_dir = pathlib.Path(sys.argv[sys.argv.index("--paths") + 1])
completed = audio_dir / "abcdefghijk.m4a"
completed.write_bytes(b"audio")
print(completed)
"""
            ),
        )
        source = SourceInfo(
            youtube_id="abcdefghijk",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            title="Original title",
            live_status="not_live",
        )

        filename = YouTubeClient(executable=str(executable)).download(
            source, self.paths.audio_dir
        )

        self.assertEqual(filename, "abcdefghijk.m4a")
        invocations = self.invocations()
        self.assertEqual(len(invocations), 2)
        self.assertNotIn("--extractor-args", invocations[0])
        self.assertIn("--js-runtimes", invocations[1])
        self.assertIn("node", invocations[1])
        self.assertIn("youtube:player_client=web_embedded", invocations[1])

    def test_download_does_not_retry_non_403_failures(self):
        executable = self.make_fake_ytdlp(exit_code=1, stderr="Video unavailable")
        source = SourceInfo(
            youtube_id="abcdefghijk",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            title="Original title",
            live_status="not_live",
        )

        with self.assertRaisesRegex(YouTubeError, "Video unavailable"):
            YouTubeClient(executable=str(executable)).download(source, self.paths.audio_dir)

        self.assertEqual(len(self.invocations()), 1)

    def test_download_rejects_reported_path_outside_audio_directory(self):
        outside = self.root / "outside.webm"
        executable = write_executable(
            self.root / "bad-yt-dlp",
            python_executable(
                f"""
import pathlib
path = pathlib.Path({str(outside)!r})
path.write_bytes(b"audio")
print(path)
"""
            ),
        )
        source = SourceInfo(
            youtube_id="abcdefghijk",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            title="Original title",
            live_status="not_live",
        )

        with self.assertRaisesRegex(YouTubeError, "outside managed audio"):
            YouTubeClient(executable=str(executable)).download(source, self.paths.audio_dir)


if __name__ == "__main__":
    unittest.main()
