# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

`traumajunkee-radio` (alias `tjradio`) is a macOS-only terminal radio library. A "station"
is one saved YouTube video or livestream, given a memorable name. Downloadable videos are
fetched once with yt-dlp in their original `bestaudio` format and reused locally; active
livestreams are streamed directly and never downloaded. Playback runs as a detached `mpv`
process controlled over a JSON IPC socket, so the shell prompt returns immediately.

Distributed only as a local Homebrew formula from this working copy. Nothing here is meant
to be pushed to a public tap or remote.

The design spec and the implementation plan (with a verification record) live in
`docs/superpowers/`. Read them before changing behavior; they document intent and the
tradeoffs already settled.

## Commands

```sh
# Full offline suite (127 tests, no network, no real mpv/yt-dlp/fzf)
PYTHONPATH=src python3 -m unittest discover -s tests -v

# One module, class, or test
PYTHONPATH=src python3 -m unittest tests.test_player -v
PYTHONPATH=src python3 -m unittest tests.test_app.RadioServiceTests -v
PYTHONPATH=src python3 -m unittest tests.test_matching.MatchingTests.test_minor_typo_matches -v

# Syntax check
python3 -m compileall -q src tests

# Run the CLI from source against a throwaway library
TRAUMAJUNKEE_RADIO_DATA_DIR=/tmp/tjr-data \
TRAUMAJUNKEE_RADIO_CACHE_DIR=/tmp/tjr-cache \
PYTHONPATH=src python3 -m traumajunkee_radio list --json

# Installed formula
brew audit --strict --formula traumajunkee/radio/traumajunkee-radio
brew install --build-from-source traumajunkee/radio/traumajunkee-radio
brew test traumajunkee/radio/traumajunkee-radio
```

There is no linter, formatter, or type checker configured. `pyproject.toml` carries only
metadata, script entry points, and unittest discovery.

## Hard constraints

These come from the design spec and the tests enforce most of them:

- **Standard library only** in `src/`. No third-party runtime dependencies, ever. Tests use
  `unittest` only.
- **Never invoke a shell.** Every subprocess gets an argument array (`subprocess.run`,
  `subprocess.Popen` with a list). No `shell=True`, no string commands.
- **No transcoding.** Preserve whatever file yt-dlp's `bestaudio` produces.
- **Exactly one controlled player.** Starting a station stops the previous one.
- **Every interactive operation needs a documented noninteractive form.** `--no-interactive`
  must guarantee no fzf, no prompt, no confirmation read.
- **`--help` and `--agent-help` are read-only** and are handled before `AppPaths` is
  constructed, so they never create application directories.
- **macOS paths only**, with env overrides for tests: `TRAUMAJUNKEE_RADIO_DATA_DIR`,
  `TRAUMAJUNKEE_RADIO_CACHE_DIR`.
- Accept exactly one YouTube video or livestream. Playlist processing is always disabled;
  non-YouTube extractors are rejected.

## Architecture

Layers are strictly one-directional: `cli` → `picker`/`app` → `storage`/`youtube`/`player` →
`models`/`ordering`/`paths`/`errors`. Nothing lower imports anything higher.

- **`cli.py`** — argparse setup, output formatting, exit-code mapping. `normalize_argv`
  rewrites a bare query (`tjradio morrow`) into `play morrow` before parsing. **Every new
  subcommand must be added to the `COMMANDS` set**, or `normalize_argv` swallows it as a
  station query (`tjradio search foo` would become `tjradio play search foo`). All error
  handling funnels through one `try` in `main()`; every `TraumajunkeeRadioError` carries its
  own `exit_code`. `AmbiguousMatchError` gets special treatment: interactively it reopens a
  narrowed picker and re-dispatches the command with `exact=True`; noninteractively it prints
  candidate names to stdout and exits 4.
- **`app.py` / `RadioService`** — the only place station lifecycle logic lives. Every mutation
  and `play` runs inside `operation_lock`. Collaborators (`store`, `youtube`, `player`,
  `clock`) are constructor-injected, which is how the test suite swaps in fakes.
- **`player.py`** — builds the `mpv` argv, launches it detached (`start_new_session=True`,
  output to `mpv.log`), then polls the IPC socket until `get_property pause` succeeds or
  `startup_timeout` expires. `MpvClient` speaks mpv's newline-delimited JSON IPC and matches
  on `request_id`. Downloaded stations get `--loop-file=inf` plus save/resume position; live
  stations get `--ytdl-format=bestaudio/best` and no resume.
- **`youtube.py`** — `inspect()` runs `--dump-single-json --skip-download --no-playlist` and
  validates `extractor_key == "Youtube"`, an 11-char video ID, and a known `live_status`.
  `download()` retries exactly once on HTTP 403 with `--js-runtimes node --extractor-args
  youtube:player_client=web_embedded` (this is why `node` is a formula dependency), then
  verifies the reported path is inside the managed audio dir and named `<video_id>.<ext>`.
- **`storage.py`** — versioned registry (`SCHEMA_VERSION = 2`, reads 1 and 2) written
  atomically via mkstemp + fsync + `os.replace`, mode `0600`. A v1 record is upgraded in
  memory by `_migrate_record`; `_read` deliberately never writes, because `list()` reaches it
  without holding the lock, so the file upgrades on the next mutation instead. `operation_lock` is both a threading `RLock`
  (with reentrancy depth so nested `with` blocks don't deadlock) and an `fcntl.flock` on
  `operation.lock`, so concurrent CLI invocations serialize.
- **`models.py`** — frozen slotted dataclasses. `Station.__post_init__` is the validation
  choke point: ID shape, name cleanliness, and the `kind`/`audio_filename` invariant
  (`downloaded` requires a filename, `live` forbids one). `from_dict` rejects any record
  whose field set doesn't match exactly, which is why schema migrations normalize the dict in
  `storage.py` rather than loosening the deserializer.
- **`matching.py`** — deterministic three-tier lookup, first non-empty tier wins: exact
  casefolded name → substring/all-words-present → `SequenceMatcher` ratio ≥ 0.72. `exact=True`
  stops after tier one.
- **`ordering.py`** — menu ordering policy, one pure function: controlled station first, then
  most recently played, then never played alphabetically. Presentation only; `list` keeps
  registry order so the agent contract's output order stays stable.
- **`picker.py`** — `fzf` adapter plus the interactive session. Items are tab-delimited
  `kind\tkey\tlabel` rows with `--with-nth=3..` so the machine key stays hidden but selections
  round-trip unambiguously. `select()` returns a `PickerResult` (item plus the pressed
  accelerator), takes an optional `header`, and takes `expect` keys for accelerators.
  `run_session` is the loop: it re-reads stations and status every iteration, and only a
  picker that cannot render ends the session, while a failed action prints to stderr and
  returns to the menu.

### fzf specifics worth knowing

Both learned by driving the real binary, and neither is discoverable from unit tests:

- **`ctrl-p` is not available for a keybinding.** fzf binds it to `up-match` by default (and
  `prev-history`). Verified-unbound ctrl letters are `o`, `r`, `s`, `t`, `x`. The accelerators
  use `ctrl-o` (pause/resume), `ctrl-r` (start over), `ctrl-s` (stop).
- **Exit code 1 does not always mean "cancelled".** When the typed query matches nothing fzf
  exits 1, but with `--expect` it still prints the pressed key. The parser therefore reads the
  key line before branching on the exit code; treating exit 1 as a plain cancel made an
  accelerator quit the session instead of acting on it.

### Station kind transitions

A station's `kind` is not fixed. `_prepare_live` re-inspects the canonical URL on every play:
`is_upcoming` and `post_live` raise explanatory errors and leave the record alone, while a
finished stream that became an available replay (`was_live`/`not_live`) is downloaded and
converted to a `downloaded` station in place. `_prepare_downloaded` handles the inverse gap:
a missing local file is re-downloaded from the canonical source.

## Conventions

- Every module starts with `from __future__ import annotations`; annotations throughout.
- Long, unabbreviated local names (`normalized_query`, `resolved_audio_dir`). Comments are
  rare and reserved for non-obvious intent.
- Errors carry user-facing sentences, not codes. Success goes to stdout; diagnostics to
  stderr. `--json` prints exactly one document with `sort_keys=True` and nothing else.
- Exit codes are a public contract documented in `help_text.py` and asserted in `test_cli.py`:
  0 ok, 1 internal, 2 usage, 3 not found, 4 ambiguous, 5 dependency/source/playback,
  6 conflict, 7 confirmation required.
- Any change to behavior, output, or exit codes has to be reflected in `help_text.py`
  (both `HUMAN_EPILOG` and `AGENT_HELP`) and `README.md`. The agent contract is meant to be
  sufficient without reading the source.

## Testing approach

No network, no real `mpv`, `yt-dlp`, or `fzf`. Two patterns:

1. **Injected fakes** for service-level tests (`test_app.py`, `test_cli.py`, `test_picker.py`)
   using the constructor seams on `RadioService` and `main()`
   (`service_factory`, `picker_factory`, `stdin`, `environ`).
2. **Fake executables on disk** for the subprocess boundary (`test_youtube.py`,
   `test_player.py`) via `tests/fakes.py` — generated Python scripts that record their argv to
   a JSONL file and emit canned output. This is how argv construction gets asserted.

Every test builds an isolated library with `AppPaths.for_test(tmpdir)`.

`ScriptedPicker` pops selections off a list, so **every session test must script a terminating
`Quit` or `None`**, or it raises `IndexError` instead of hanging. A selection entry is a label,
`None` to cancel, or `("key", "ctrl-o")` to simulate an accelerator.

The suite never launches real `fzf`, `mpv`, or `yt-dlp`. To verify the interactive session for
real, drive `fzf` inside a pty: the child needs the pty as its **controlling terminal**
(`os.setsid()` then `ioctl(TIOCSCTTY)`), because fzf takes its candidate list from stdin but
reads keystrokes from `/dev/tty`. Drain the pty on a thread or fzf's redraws will block it.

## Releasing

The version string appears in three places and they must stay in lockstep:
`pyproject.toml`, `src/traumajunkee_radio/__init__.py` (`__version__`), and
`Formula/traumajunkee-radio.rb` (the two `--version` assertions in the `test do` block).
Bump the first two while developing and leave the formula alone until release, since its
assertions are checked against the tagged revision, not the working tree.

The formula pins a git `tag` **and** `revision` pointing at this local checkout, so a release
is: bump the version, commit, tag `vX.Y.Z`, then update the formula's `tag` and `revision` to
that commit in a separate `build: release Homebrew formula X.Y.Z` commit. Homebrew's source
cache may need to be refreshed before it sees the new revision.

Commit subjects follow Conventional Commits (`feat:`, `fix:`, `docs:`, `build:`, `refactor:`,
`chore:`) in the imperative mood.
