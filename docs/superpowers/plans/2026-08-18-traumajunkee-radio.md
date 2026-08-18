# traumajunkee-radio Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and locally install `traumajunkee-radio`, with `tjradio` as its
shorter command alias. The macOS CLI saves single YouTube videos or livestreams
as named stations and controls one detached mpv audio player.

**Architecture:** A standard-library Python package separates persistent station storage, yt-dlp source handling, mpv IPC playback, station use cases, and terminal presentation. A local Homebrew tap installs the package and declares `python@3.14`, `fzf`, `yt-dlp`, `mpv`, and `node` as direct dependencies. Node supports yt-dlp's JavaScript runtime when a 403 download needs the embedded-client fallback.

**Tech Stack:** Python 3.14 standard library, `unittest`, `fzf`, `yt-dlp`, mpv JSON IPC, Homebrew Formula DSL, macOS.

## Global Constraints

- Support macOS only in v0.1.0.
- Accept exactly one YouTube video or livestream; reject playlist-only and non-YouTube sources.
- Preserve yt-dlp's `bestaudio` file without transcoding.
- Run playback detached and allow exactly one controlled player.
- Keep the interactive picker optional; every operation must have a documented noninteractive form.
- `--agent-help` and `--help` must be read-only and sufficient without project source access.
- Use only the Python standard library inside the application.
- Never invoke external programs through a shell.
- Keep user data under `~/Library/Application Support/traumajunkee-radio` and runtime data under `~/Library/Caches/traumajunkee-radio`, with test overrides.
- Do not publish the project or tap to any remote.

## File Structure

```text
src/
├── traumajunkee-radio.py              # Installed Python entry script
└── traumajunkee_radio/
    ├── __init__.py           # Version and package exports
    ├── __main__.py           # python -m entry point
    ├── app.py                # Station use cases and lifecycle orchestration
    ├── cli.py                # Argument parsing, output, and exit statuses
    ├── errors.py             # Typed application errors and exit codes
    ├── help_text.py          # Human examples and dedicated agent contract
    ├── matching.py           # Deterministic station-query matching
    ├── models.py             # Station, source, runtime, and status models
    ├── paths.py              # macOS paths, overrides, and directory creation
    ├── picker.py             # fzf adapter and interactive workflows
    ├── player.py             # Detached mpv launch and JSON IPC control
    ├── storage.py            # Versioned registry, runtime state, lock, atomic IO
    └── youtube.py            # yt-dlp inspection and original-audio download
tests/
├── __init__.py
├── fakes.py                  # Temporary fake executable helpers
├── test_app.py               # End-to-end use-case tests with fakes
├── test_cli.py               # Parsing, output, help, and exit contracts
├── test_matching.py          # Exact, partial, typo, and ambiguity tests
├── test_picker.py            # fzf invocation and menu action tests
├── test_player.py            # mpv command, IPC, detach, and stale-state tests
├── test_storage.py           # Registry schema, locking, and path-safety tests
└── test_youtube.py           # Metadata classification and download tests
Formula/traumajunkee-radio.rb          # Local tap formula
README.md                     # Human installation and usage guide
LICENSE                       # MIT license
pyproject.toml                # unittest discovery and project metadata
```

---

### Task 1: Core models, paths, storage, and matching

**Files:**
- Create: `src/traumajunkee_radio/__init__.py`
- Create: `src/traumajunkee_radio/errors.py`
- Create: `src/traumajunkee_radio/models.py`
- Create: `src/traumajunkee_radio/paths.py`
- Create: `src/traumajunkee_radio/storage.py`
- Create: `src/traumajunkee_radio/matching.py`
- Create: `tests/__init__.py`
- Create: `tests/test_storage.py`
- Create: `tests/test_matching.py`
- Create: `pyproject.toml`

**Interfaces:**
- Produces: `AppPaths.from_environment(environ: Mapping[str, str] | None) -> AppPaths`
- Produces: `Station.from_dict(data: Mapping[str, object]) -> Station`
- Produces: `Station.to_dict() -> dict[str, object]`
- Produces: `StationStore.list() -> list[Station]`, `add`, `replace`, `delete`, and `find_by_youtube_id`
- Produces: `RuntimeStore.read() -> RuntimeState | None`, `write`, and `clear`
- Produces: `operation_lock(paths: AppPaths) -> ContextManager[None]`
- Produces: `match_stations(stations: Sequence[Station], query: str, exact: bool = False) -> list[Station]`

- [x] **Step 1: Write failing storage and matching tests**

```python
class StorageTests(unittest.TestCase):
    def test_registry_round_trip_and_atomic_replacement(self):
        paths = AppPaths.for_test(Path(self.tempdir.name))
        store = StationStore(paths)
        station = Station.downloaded(
            youtube_id="abcdefghijk",
            name="TES Morrowind Lo-Fi",
            canonical_url="https://www.youtube.com/watch?v=abcdefghijk",
            audio_filename="abcdefghijk.webm",
            source_title="Morrowind",
        )
        store.add(station)
        self.assertEqual(store.list(), [station])
        self.assertEqual(json.loads(paths.registry.read_text())["schema_version"], 1)

    def test_resolve_audio_rejects_path_escape(self):
        paths = AppPaths.for_test(Path(self.tempdir.name))
        with self.assertRaises(UnsafePathError):
            paths.resolve_audio("../outside.webm")


class MatchingTests(unittest.TestCase):
    def test_exact_match_wins_and_partial_ambiguity_is_preserved(self):
        stations = [station("Morrowind Lo-Fi"), station("Morrowind Ambience")]
        self.assertEqual(match_stations(stations, "morrowind lo-fi"), [stations[0]])
        self.assertEqual(match_stations(stations, "morrowind"), stations)

    def test_minor_typo_matches_one_station(self):
        target = station("Morrowind Lo-Fi")
        self.assertEqual(match_stations([target], "morowind"), [target])
```

- [x] **Step 2: Run the focused tests and verify import failures**

Run: `python3 -m unittest tests.test_storage tests.test_matching -v`

Expected: FAIL because `traumajunkee_radio.models`, `storage`, and `matching` do not exist.

- [x] **Step 3: Implement typed errors, dataclasses, path resolution, atomic JSON, locking, and matching**

Use these central types and exit codes:

```python
class ExitCode(IntEnum):
    OK = 0
    INTERNAL = 1
    USAGE = 2
    NOT_FOUND = 3
    AMBIGUOUS = 4
    OPERATION_FAILED = 5
    CONFLICT = 6
    CONFIRMATION_REQUIRED = 7


@dataclass(frozen=True, slots=True)
class Station:
    youtube_id: str
    name: str
    canonical_url: str
    kind: Literal["downloaded", "live"]
    live_status: str
    audio_filename: str | None
    source_title: str
    created_at: str
    updated_at: str
    last_checked_at: str
```

`StationStore` must validate schema version 1, reject duplicate YouTube IDs and
case-insensitive names, hold `fcntl.flock` for mutations, write a temporary
file in the registry directory, flush and `os.fsync`, then call `os.replace`.
`AppPaths.resolve_audio` must accept a filename only and verify the resolved
parent is exactly the managed audio directory.

Matching order is exact case-folded name, all-token or substring candidates,
then `difflib.SequenceMatcher` candidates at a documented threshold. Never
reduce multiple candidates to the top score.

- [x] **Step 4: Run focused tests**

Run: `PYTHONPATH=src python3 -m unittest tests.test_storage tests.test_matching -v`

Expected: PASS.

- [x] **Step 5: Commit the foundation**

```bash
git add pyproject.toml src/traumajunkee_radio tests/test_storage.py tests/test_matching.py tests/__init__.py
git commit -m "feat: add station storage and matching"
```

---

### Task 2: YouTube inspection and original-audio download

**Files:**
- Create: `src/traumajunkee_radio/youtube.py`
- Create: `tests/fakes.py`
- Create: `tests/test_youtube.py`

**Interfaces:**
- Consumes: `AppPaths`, `Station`, and typed errors from Task 1
- Produces: `SourceInfo(youtube_id, canonical_url, title, live_status)`
- Produces: `YouTubeClient.inspect(url: str) -> SourceInfo`
- Produces: `YouTubeClient.download(source: SourceInfo, audio_dir: Path) -> str`

- [x] **Step 1: Write failing inspection and download tests using a fake yt-dlp**

```python
def test_inspect_canonicalizes_parameterized_short_url(self):
    client = YouTubeClient(executable=self.fake_ytdlp)
    source = client.inspect("https://youtu.be/abcdefghijk?si=tracking")
    self.assertEqual(source.youtube_id, "abcdefghijk")
    self.assertEqual(source.canonical_url, "https://www.youtube.com/watch?v=abcdefghijk")
    self.assertEqual(source.live_status, "not_live")

def test_inspect_rejects_non_youtube_extractor(self):
    self.fake_metadata["extractor_key"] = "Generic"
    with self.assertRaises(UnsupportedSourceError):
        self.client.inspect("https://example.com/video")

def test_download_returns_original_extension(self):
    filename = self.client.download(self.source, self.paths.audio_dir)
    self.assertEqual(filename, "abcdefghijk.webm")
    self.assertTrue((self.paths.audio_dir / filename).is_file())
```

- [x] **Step 2: Run the focused test and verify failure**

Run: `PYTHONPATH=src python3 -m unittest tests.test_youtube -v`

Expected: FAIL because `traumajunkee_radio.youtube` does not exist.

- [x] **Step 3: Implement yt-dlp argument construction and strict metadata validation**

Inspection must invoke:

```python
[
    executable,
    "--dump-single-json",
    "--skip-download",
    "--no-playlist",
    "--no-warnings",
    "--",
    submitted_url,
]
```

Accept only `extractor_key == "Youtube"`, an 11-character ID matching
`[0-9A-Za-z_-]{11}`, and live statuses `is_live`, `is_upcoming`, `post_live`,
`was_live`, or `not_live`. Build the canonical watch URL from the ID.

Download with `--no-playlist`, `--format bestaudio`, an ID-based output
template, and `--print after_move:filepath`. Do not pass `--extract-audio` or
an audio format. Validate that the reported completed path is a direct child
of the managed audio directory and return only its filename.

- [x] **Step 4: Run YouTube and foundation tests**

Run: `PYTHONPATH=src python3 -m unittest tests.test_youtube tests.test_storage -v`

Expected: PASS.

- [x] **Step 5: Commit YouTube handling**

```bash
git add src/traumajunkee_radio/youtube.py tests/fakes.py tests/test_youtube.py
git commit -m "feat: inspect and download YouTube stations"
```

---

### Task 3: Detached mpv playback and JSON IPC

**Files:**
- Create: `src/traumajunkee_radio/player.py`
- Create: `tests/test_player.py`
- Modify: `src/traumajunkee_radio/models.py`
- Modify: `src/traumajunkee_radio/storage.py`

**Interfaces:**
- Consumes: `AppPaths`, `RuntimeStore`, `Station`, and typed errors
- Produces: `PlayerController.start(station: Station, media: Path | str) -> PlaybackStatus`
- Produces: `PlayerController.stop() -> PlaybackStatus`
- Produces: `PlayerController.pause()`, `resume()`, and `status()`
- Produces: `MpvClient.command(command: list[object]) -> object`

- [x] **Step 1: Write failing command, detach, IPC, and stale-state tests**

```python
def test_local_command_loops_resumes_and_has_private_socket(self):
    args = controller.build_command(station, Path("/audio/abcdefghijk.webm"))
    self.assertIn("--no-video", args)
    self.assertIn("--loop-file=inf", args)
    self.assertIn("--save-position-on-quit=yes", args)
    self.assertIn(f"--input-ipc-server={paths.socket}", args)

def test_live_command_uses_audio_only_ytdl(self):
    args = controller.build_command(live_station, live_station.canonical_url)
    self.assertIn("--ytdl-format=bestaudio/best", args)
    self.assertNotIn("--loop-file=inf", args)

def test_stop_sends_quit_and_clears_runtime_state(self):
    controller.stop()
    self.assertEqual(fake_ipc.commands, [["quit"]])
    self.assertIsNone(runtime_store.read())
```

- [x] **Step 2: Run the focused test and verify failure**

Run: `PYTHONPATH=src python3 -m unittest tests.test_player -v`

Expected: FAIL because `traumajunkee_radio.player` does not exist.

- [x] **Step 3: Implement Unix-socket IPC and playback status models**

Use newline-terminated mpv JSON messages:

```python
payload = json.dumps({"command": command}, separators=(",", ":")).encode() + b"\n"
```

Read one newline-terminated response, require `error == "success"`, and return
its `data`. Query `pause` for status. Treat an absent or unresponsive socket as
stale and clear runtime files.

- [x] **Step 4: Implement safe detached launch and single-player stop**

Launch `subprocess.Popen` with `stdin=DEVNULL`, both output streams directed to
the cache log, `start_new_session=True`, `close_fds=True`, and no shell. Wait up
to eight seconds for the socket to answer a benign property query. On failure,
terminate the just-launched child and do not retain active runtime state.

Local playback must pass looping, save-position, watch-later, title, media-key,
and isolated-config arguments. Live playback must pass the canonical URL and
audio-only ytdl format. Stop sends `quit`, waits for socket removal, and uses a
PID fallback only when `ps` proves the process command contains the exact
application-owned socket argument.

- [x] **Step 5: Run player tests**

Run: `PYTHONPATH=src python3 -m unittest tests.test_player -v`

Expected: PASS.

- [x] **Step 6: Commit playback control**

```bash
git add src/traumajunkee_radio/models.py src/traumajunkee_radio/storage.py src/traumajunkee_radio/player.py tests/test_player.py
git commit -m "feat: control detached mpv playback"
```

---

### Task 4: Station lifecycle service

**Files:**
- Create: `src/traumajunkee_radio/app.py`
- Create: `tests/test_app.py`
- Modify: `src/traumajunkee_radio/models.py`

**Interfaces:**
- Consumes: `StationStore`, `YouTubeClient`, `PlayerController`, `match_stations`
- Produces: `RadioService.add(url, name) -> AddResult`
- Produces: `RadioService.play(query, exact=False) -> PlayResult`
- Produces: `RadioService.rename(query, new_name, exact=False) -> Station`
- Produces: `RadioService.delete(query, exact=False) -> Station`
- Produces: `RadioService.list_stations() -> list[Station]`

- [x] **Step 1: Write failing use-case tests**

```python
def test_add_downloaded_station_commits_only_after_download(self):
    result = service.add("https://youtu.be/abcdefghijk", "Morrowind")
    self.assertEqual(result.station.kind, "downloaded")
    self.assertEqual(store.find_by_youtube_id("abcdefghijk"), result.station)

def test_duplicate_id_does_not_download_twice(self):
    service.add(self.url, "Morrowind")
    with self.assertRaises(DuplicateStationError) as caught:
        service.add(self.url + "&list=PL123", "Another")
    self.assertEqual(caught.exception.station.name, "Morrowind")
    self.assertEqual(youtube.download_calls, 1)

def test_live_station_becomes_downloaded_when_replay_is_ready(self):
    station = service.add(self.live_url, "Claude FM").station
    youtube.next_status = "was_live"
    service.play("Claude FM")
    self.assertEqual(store.find_by_youtube_id(station.youtube_id).kind, "downloaded")

def test_switch_stops_current_station_before_starting_next(self):
    service.play("First")
    service.play("Second")
    self.assertEqual(player.events[-2:], ["stop", "start:Second"])
```

- [x] **Step 2: Run the focused test and verify failure**

Run: `PYTHONPATH=src python3 -m unittest tests.test_app -v`

Expected: FAIL because `traumajunkee_radio.app` does not exist.

- [x] **Step 3: Implement add, live transition, recovery, and duplicate results**

Hold the operation lock around each mutating lifecycle. For downloads, add or
replace the registry only after `YouTubeClient.download` returns a validated
filename. Reinspect live stations before play. Convert `was_live` and
`not_live` to downloaded records. Return specific operation errors for
`is_upcoming` and `post_live`. Redownload a downloaded station once when its
managed file is missing.

- [x] **Step 4: Implement safe play, rename, and delete**

Resolve station queries with `match_stations`; raise typed no-match and
ambiguous-match errors with candidate records. Stop an active station before
deleting it. Delete the registry record only after successful stop, then
unlink the validated managed audio path. Starting any station calls stop first
and then starts its replacement.

- [x] **Step 5: Run all service-layer tests**

Run: `PYTHONPATH=src python3 -m unittest tests.test_app tests.test_youtube tests.test_player -v`

Expected: PASS.

- [x] **Step 6: Commit station lifecycle**

```bash
git add src/traumajunkee_radio/app.py src/traumajunkee_radio/models.py tests/test_app.py
git commit -m "feat: orchestrate station lifecycle"
```

---

### Task 5: CLI parsing, help, JSON, and agent contract

**Files:**
- Create: `src/traumajunkee_radio/help_text.py`
- Create: `src/traumajunkee_radio/cli.py`
- Create: `src/traumajunkee_radio/__main__.py`
- Create: `src/traumajunkee-radio.py`
- Create: `tests/test_cli.py`

**Interfaces:**
- Consumes: `RadioService`, models, and typed errors
- Produces: `build_parser() -> argparse.ArgumentParser`
- Produces: `normalize_argv(argv: Sequence[str]) -> list[str]`
- Produces: `main(argv: Sequence[str] | None = None, environ: Mapping[str, str] | None = None) -> int`
- Produces: `AGENT_HELP: str`

- [x] **Step 1: Write failing CLI and help contract tests**

```python
def test_agent_help_is_read_only_and_documents_automation(self):
    code, stdout, stderr = run_cli(["--agent-help"], forbidden_service_factory)
    self.assertEqual(code, 0)
    self.assertIn("traumajunkee-radio list --json", stdout)
    self.assertIn("--no-interactive", stdout)
    self.assertIn("Exit statuses", stdout)
    self.assertEqual(stderr, "")

def test_list_json_is_one_document(self):
    code, stdout, _ = run_cli(["list", "--json"], service)
    self.assertEqual(code, 0)
    self.assertEqual(json.loads(stdout)["schema_version"], 1)

def test_shorthand_query_starts_without_picker(self):
    code, _, _ = run_cli(["Morrowind"], service)
    self.assertEqual(code, 0)
    service.play.assert_called_once_with("Morrowind", exact=False)

def test_noninteractive_ambiguous_query_prints_candidates(self):
    code, stdout, _ = run_cli(
        ["--no-interactive", "play", "morrowind"], ambiguous_service)
    self.assertEqual(code, ExitCode.AMBIGUOUS)
    self.assertIn("Morrowind Lo-Fi", stdout)
```

- [x] **Step 2: Run the focused test and verify failure**

Run: `PYTHONPATH=src python3 -m unittest tests.test_cli -v`

Expected: FAIL because `traumajunkee_radio.cli` and `help_text` do not exist.

- [x] **Step 3: Implement parser and lazy initialization**

Parse `--help`, `--agent-help`, and `--version` before constructing paths or
services. Rewrite a first positional token that is not a known subcommand into
`play QUERY`. Add `play`, `add`, `list`, `status`, `pause`, `resume`, `stop`,
`rename`, and `delete` subparsers. Reject missing interactive values when
`--no-interactive` is present or input is not a TTY.

- [x] **Step 4: Implement stable output and error mapping**

Map every `TraumajunkeeRadioError.exit_code` directly to the documented integer. Keep
successful data on stdout and diagnostics on stderr. `list --json` emits the
versioned station object; `status --json` emits exactly the approved status
schema. `delete` in noninteractive mode requires `--yes`.

Write comprehensive `argparse` descriptions and examples. The top-level help
must visibly advertise `--agent-help`. `AGENT_HELP` must document copyable
noninteractive commands, mutation behavior, output streams, JSON, and all exit
statuses.

- [x] **Step 5: Run CLI tests and compile the package**

Run: `PYTHONPATH=src python3 -m unittest tests.test_cli -v`

Run: `python3 -m compileall -q src tests`

Expected: both commands succeed.

- [x] **Step 6: Commit the noninteractive CLI**

```bash
git add src/traumajunkee_radio/help_text.py src/traumajunkee_radio/cli.py src/traumajunkee_radio/__main__.py src/traumajunkee-radio.py tests/test_cli.py
git commit -m "feat: add documented command interface"
```

---

### Task 6: fzf picker and complete integration flows

**Files:**
- Create: `src/traumajunkee_radio/picker.py`
- Create: `tests/test_picker.py`
- Modify: `src/traumajunkee_radio/cli.py`
- Modify: `tests/test_app.py`
- Modify: `tests/test_cli.py`

**Interfaces:**
- Consumes: `RadioService` and CLI interaction policy
- Produces: `FzfPicker.select(items: Sequence[PickerItem], prompt: str) -> PickerItem | None`
- Produces: `run_main_menu(service: RadioService, picker: FzfPicker) -> int`

- [x] **Step 1: Write failing picker and first-run tests**

```python
def test_picker_uses_arrow_search_process_without_shell(self):
    picker.select([PickerItem("station", "abcdefghijk", "Morrowind")], "Station> ")
    call = popen.call_args
    self.assertEqual(call.args[0][0], "fzf")
    self.assertFalse(call.kwargs.get("shell", False))

def test_main_menu_shows_contextual_stop(self):
    service.status.return_value = PlaybackStatus.playing(self.station)
    run_main_menu(service, picker_that_captures_items)
    self.assertIn("Stop playback", picker_that_captures_items.labels)

def test_first_run_explains_and_offers_add(self):
    service.list_stations.return_value = []
    code, output = run_interactive_menu(service, selections=["Add a station"])
    self.assertEqual(code, 0)
    self.assertIn("Add your first station", output)
```

- [x] **Step 2: Run picker tests and verify failure**

Run: `PYTHONPATH=src python3 -m unittest tests.test_picker -v`

Expected: FAIL because `traumajunkee_radio.picker` does not exist.

- [x] **Step 3: Implement fzf adapter and contextual menus**

Pass display labels to `fzf --height=80% --layout=reverse --border --no-multi`
through stdin and parse an opaque tab-separated item key from stdout. Reject
station names containing control characters at model validation so item
framing remains safe.

Implement main, rename, and delete pickers. Main selection plays a station or
runs Add, Rename, Delete, Stop, or Quit. Duplicate add presents Play, Rename,
or Cancel. Interactive add prompts for URL and a nonempty name; interactive
delete asks for a clear yes/no confirmation.

- [x] **Step 4: Wire interaction into CLI ambiguity and no-argument paths**

No arguments plus a TTY runs `run_main_menu`. Ambiguous direct play plus a TTY
runs a narrowed station picker. `--no-interactive` and non-TTY execution never
instantiate `FzfPicker`.

- [x] **Step 5: Run the complete offline suite**

Run: `PYTHONPATH=src python3 -m unittest discover -s tests -v`

Expected: PASS with fake executables and isolated temporary directories.

- [x] **Step 6: Commit interactive UX**

```bash
git add src/traumajunkee_radio/picker.py src/traumajunkee_radio/cli.py tests/test_picker.py tests/test_app.py tests/test_cli.py
git commit -m "feat: add interactive station picker"
```

---

### Task 7: Documentation, local formula, installation, and real verification

**Files:**
- Create: `README.md`
- Create: `LICENSE`
- Create: `Formula/traumajunkee-radio.rb`
- Modify: `pyproject.toml`
- Modify: `docs/superpowers/plans/2026-08-18-traumajunkee-radio.md`

**Interfaces:**
- Consumes: completed source and tests
- Produces: local tap `traumajunkee/radio/traumajunkee-radio`
- Produces: installed `traumajunkee-radio` command version `0.1.0`

- [x] **Step 1: Write README and license**

README must contain local-tap installation, first-run use, all commands,
downloaded versus live behavior, storage paths, agent help, troubleshooting,
uninstall behavior, and a clear statement that the tool accepts single YouTube
items only. Keep command help sufficient when README is unavailable.

- [x] **Step 2: Run the full source test suite**

Run: `PYTHONPATH=src python3 -m unittest discover -s tests -v`

Run: `python3 -m compileall -q src tests`

Expected: PASS.

- [x] **Step 3: Commit release source and tag it**

```bash
git add README.md LICENSE pyproject.toml src tests
git commit -m "docs: document traumajunkee-radio"
git tag -a v0.1.0 -m "traumajunkee-radio 0.1.0"
```

Record the tagged commit SHA for the formula.

- [x] **Step 4: Create the local formula with the tagged revision**

```ruby
class TraumajunkeeRadio < Formula
  desc "Personal YouTube audio station manager for macOS"
  homepage "file:///Users/adamwalton/Developer/traumajunkee-radio"
  url "file:///Users/adamwalton/Developer/traumajunkee-radio",
      using: :git,
      tag: "v0.1.0"
  license "MIT"

  depends_on "fzf"
  depends_on "mpv"
  depends_on "node"
  depends_on "python@3.14"
  depends_on "yt-dlp"

  def install
    libexec.install "src/traumajunkee_radio", "src/traumajunkee-radio.py"
    python = Formula["python@3.14"].opt_bin/"python3.14"
    (bin/"traumajunkee-radio").write <<~SH
      #!/bin/sh
      exec "#{python}" "#{libexec}/traumajunkee-radio.py" "$@"
    SH
  end

  test do
    assert_match "traumajunkee-radio 0.1.0", shell_output("#{bin}/traumajunkee-radio --version")
    assert_match "--agent-help", shell_output("#{bin}/traumajunkee-radio --help")
  end
end
```

Before committing the formula, run `git rev-list -n 1 v0.1.0` and add its exact
40-character output as the `revision:` keyword beside `tag:` in the `url`
declaration. Verify `git rev-parse v0.1.0^{commit}` prints the same value. This
runtime-derived value cannot be known until the release-source commit exists.

- [x] **Step 5: Audit and install through the local tap**

Run:

```bash
brew tap traumajunkee/radio /Users/adamwalton/Developer/traumajunkee-radio
brew audit --strict --formula traumajunkee/radio/traumajunkee-radio
brew install --build-from-source traumajunkee/radio/traumajunkee-radio
brew test traumajunkee/radio/traumajunkee-radio
```

Expected: formula installation and formula test succeed. Any local-only URL
audit warning must be documented as local-packaging-specific; all functional
formula checks must pass.

- [x] **Step 6: Verify installed help and isolated noninteractive operations**

Run the installed `--version`, `--help`, `--agent-help`, `list`, `list --json`,
`status`, and `status --json` with `TRAUMAJUNKEE_RADIO_DATA_DIR` and
`TRAUMAJUNKEE_RADIO_CACHE_DIR` pointing to a new temporary test root. Confirm help does
not create the roots and the data commands return valid empty-state output.

- [x] **Step 7: Run real downloadable and live smoke checks**

Use a small public-domain or Creative Commons YouTube video and an official
public livestream in temporary application directories. Verify canonical ID
deduplication, original-format audio reuse, detached playback, pause, resume,
status, switch, stop, local looping, saved position, and absence of a live
audio download. Confirm macOS Control Center exposes the mpv station title and
play/pause controls when observable.

- [x] **Step 8: Reinstall and final regression**

Run:

```bash
brew uninstall traumajunkee-radio
brew install --build-from-source traumajunkee/radio/traumajunkee-radio
brew test traumajunkee/radio/traumajunkee-radio
PYTHONPATH=src python3 -m unittest discover -s tests -v
git status --short
```

Expected: reinstall succeeds, all tests pass, and the worktree is clean after
committing any verification-document updates.

- [x] **Step 9: Commit formula and verification notes**

```bash
git add Formula/traumajunkee-radio.rb docs/superpowers/plans/2026-08-18-traumajunkee-radio.md
git commit -m "build: add local Homebrew formula"
```

## Verification Record

Completed on 2026-08-18 against the installed Homebrew formula at version
0.1.0.

- `PYTHONPATH=src python3 -m unittest discover -s tests -v`: 73 tests passed.
- `python3 -m compileall -q src tests` and `git diff --check`: passed.
- Forced the local Homebrew source cache to the tagged revision
  `d18296706dd96014b09445631c525e02ef8dc8df`, reinstalled from source, and
  passed `brew test traumajunkee/radio/traumajunkee-radio`.
- Homebrew strict audit and style report only the intentional `file://`
  homepage warning. The project is a user-local tap and has no remote homepage.
- A real parameterized `youtu.be` URL downloaded through the installed command
  after its ordinary request received HTTP 403. The retry used yt-dlp's
  token-free `web_embedded` client and preserved the original AAC `.m4a` file.
- A second URL form for the same video resolved to the same canonical ID and
  exited 6 as a duplicate.
- A real active Lofi Girl livestream was saved as a live station and played
  without creating an audio file.
- Detached playback returned to the prompt, switched from live PID 94839 to
  downloaded PID 94912, and terminated the old process. Pause, resume, status,
  and stop succeeded.
- mpv persisted `start=181.706903` for the downloaded station. Looping and
  resume arguments are also covered by the player command test.
- The installed `tjradio` alias opened the fzf arrow picker with both stations
  and Add, Rename, Delete, and Quit actions; Escape exited successfully.
- The computer-use layer could not target macOS Control Center, so its visible
  panel was not asserted. The installed player command includes mpv's media-key,
  forced-media-title, and accessory activation settings, and playback control
  was verified through mpv IPC.
