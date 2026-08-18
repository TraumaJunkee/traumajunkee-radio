# traumajunkee-radio Design Specification

Date: 2026-08-18

Status: Approved design

## Objective

Build `traumajunkee-radio`, with the shorter `tjradio` command alias, as a
personal macOS command-line radio library that turns a single YouTube video or
livestream into a named station. Downloadable videos
are cached locally in YouTube's best available original audio format. Active
livestreams are played directly without being downloaded.

The command must support a polished interactive picker for humans and a fully
documented, noninteractive interface for scripts and AI agents. Playback runs
in the background, integrates with macOS media controls through `mpv`, and
returns the shell prompt after startup.

## Non-goals

- Supporting sources other than YouTube.
- Importing YouTube playlists or treating a playlist as one station.
- Uploading the project or Homebrew tap to a public or private remote.
- Building a custom macOS menu bar application or media controller.
- Transcoding downloaded audio into a uniform file format.
- Running a permanent `traumajunkee-radio` daemon.

## Technology and dependencies

The application is written in Python and uses only the Python standard
library. It coordinates these Homebrew dependencies:

- `python@3.14` runs the application.
- `fzf` supplies the arrow-key, type-to-search picker.
- `yt-dlp` inspects YouTube sources and downloads audio.
- `mpv` plays local files and YouTube livestreams.

The `mpv` formula brings `ffmpeg` transitively. `traumajunkee-radio` does not invoke a
shell to run these programs. Every subprocess receives an argument array.

## Command interface

### Interactive entry point

`tjradio` is an exact alias for `traumajunkee-radio`; all examples and contracts
apply to both installed command names.

Running `traumajunkee-radio` with no arguments in a terminal opens the main picker. On
the first run, when no stations exist, it prints a short introduction and
offers to add the first station.

The main picker contains saved station names and contextual actions:

```text
Now playing: TES Morrowind Lo-Fi

TES Morrowind Lo-Fi
Claude FM
Add a station
Rename a station
Delete a station
Stop playback
```

`Stop playback` is shown only when a controlled player is active. Rename and
delete open a station picker before prompting for the change. Deletion always
requires confirmation in interactive mode.

Running `traumajunkee-radio` with no arguments when standard input is not a terminal is
an error. It prints a short instruction to use `list`, `play`, or
`--agent-help` and exits without opening `fzf`.

### Direct station playback

The main shorthand is:

```sh
traumajunkee-radio "TES Morrowind Lo-Fi"
```

This searches saved stations, starts the selected station in the background,
and returns to the shell. The explicit equivalent is:

```sh
traumajunkee-radio play "TES Morrowind Lo-Fi"
```

When a query has one match, playback starts without opening the main picker.
When an interactive terminal has multiple matches, `traumajunkee-radio` opens a picker
containing only those matches. When interaction is disabled or unavailable,
an ambiguous query prints the matching stations and returns the documented
ambiguous-match exit status.

Reserved subcommand names can still be used as station names through
`traumajunkee-radio play --exact NAME`.

### Commands

```text
traumajunkee-radio                         Open the interactive picker
traumajunkee-radio QUERY                   Find and play a station
traumajunkee-radio play QUERY              Find and play a station
traumajunkee-radio add [URL] [--name NAME] Add one video or livestream
traumajunkee-radio list [--json]           Print saved stations without a picker
traumajunkee-radio status [--json]         Print playback status
traumajunkee-radio pause                   Pause the active player
traumajunkee-radio resume                  Resume the active player
traumajunkee-radio stop                    Stop the active player
traumajunkee-radio rename QUERY [--name NAME] Rename a station
traumajunkee-radio delete QUERY [--yes]    Delete a station and its audio
traumajunkee-radio --help                  Print human-oriented help
traumajunkee-radio --agent-help            Print the automation contract
traumajunkee-radio --version               Print the installed version
```

`--no-interactive` is a global option. It guarantees that no picker, prompt,
or confirmation request can open. Missing required values, ambiguous matches,
and unconfirmed destructive operations become errors.

`list` always prints without invoking `fzf`. Its default format is one station
per line. `list --json` returns the complete machine-readable station list.

`status` reports `stopped`, `starting`, `playing`, or `paused`. A stopped state
is a successful status result, not an error.

`stop` is idempotent. If no controlled player is active, it reports that
nothing is playing and exits successfully.

### Human help

`traumajunkee-radio --help` documents:

- The purpose and station model.
- Every command and global option.
- Interactive versus noninteractive behavior.
- Examples for downloaded videos and livestreams.
- Fuzzy station lookup and exact matching.
- Duplicate URL behavior.
- Playback, pause, resume, stop, rename, and deletion.
- Plain and JSON list and status output.
- Data, cache, and log locations.
- Exit-status categories.
- The existence and purpose of `--agent-help`.

Each subcommand also supports focused help, such as
`traumajunkee-radio add --help`.

Human help is read-only. It does not create application directories, read the
station registry, or change playback.

### Agent help

`traumajunkee-radio --agent-help` is a separate, read-only help surface for AI agents,
automation, and tools. It prints and exits without creating application
directories, reading the station registry, or changing playback.

It contains:

- Commands guaranteed to be noninteractive.
- The use of `--no-interactive`.
- Plain-text and JSON station discovery.
- Exact background playback commands.
- Fully specified noninteractive add, rename, and delete commands.
- Ambiguous-match behavior.
- Standard output and standard error rules.
- Exit statuses.
- JSON response schemas for `list` and `status`.
- Which operations mutate files or playback state.
- Copyable examples for common agent tasks.

Human and agent help never use a pager. Color is disabled when standard output
is not a terminal.

### Output contract

Successful command results go to standard output. Progress messages and
diagnostics go to standard error. In JSON mode, standard output contains one
valid JSON document and no decorative text.

`list --json` returns the registry schema documented under Storage model. The
`stations` array is empty when no stations exist. `status --json` returns:

```json
{
  "state": "playing",
  "station": {
    "youtube_id": "abcdefghijk",
    "name": "TES Morrowind Lo-Fi",
    "kind": "downloaded"
  },
  "paused": false,
  "started_at": "2026-08-18T18:00:00Z"
}
```

When stopped, `state` is `stopped`, `station` is `null`, `paused` is `false`,
and `started_at` is `null`.

Exit statuses are stable:

| Status | Meaning |
| --- | --- |
| 0 | Success |
| 1 | Internal storage or unexpected application failure |
| 2 | Invalid command usage or unsupported input |
| 3 | Station or active player not found |
| 4 | Ambiguous station query in noninteractive mode |
| 5 | Dependency, YouTube inspection, download, or playback startup failure |
| 6 | Duplicate station or conflicting station name |
| 7 | Noninteractive destructive action missing explicit confirmation |

## Station matching

Station names are unique after case folding and trimming outer whitespace.
Lookup follows this order:

1. Exact case-insensitive name match.
2. Case-insensitive token and substring matches.
3. Minor-typo matches using Python's standard-library similarity support.

An exact match always wins. A non-exact query starts playback automatically
only when it produces one candidate. The application never guesses among
multiple candidates. Interactive ambiguity opens a narrowed `fzf` picker;
noninteractive ambiguity prints candidates and exits with status 4.

The interactive picker delegates type-to-search fuzzy ranking to `fzf`.

## URL handling and source classification

The application gives the submitted URL to `yt-dlp` instead of attempting to
parse or clean it with application-owned regular expressions. Inspection uses
single-item and no-download behavior.

The result is accepted only when it came from yt-dlp's YouTube video extractor
and contains one valid YouTube video ID. This supports standard watch URLs,
`youtu.be` shortened links, `/live/` links, `/shorts/` links, and links with
sharing, timestamp, tracking, or playlist parameters.

After inspection, `traumajunkee-radio` constructs and stores this canonical URL:

```text
https://www.youtube.com/watch?v=VIDEO_ID
```

All later download and playback operations use the canonical URL. This removes
timestamp, tracking, sharing, and playlist parameters. A video URL containing
`list=...` is treated as that one video because all yt-dlp operations use
`--no-playlist`. A playlist-only URL is rejected because it does not resolve to
one YouTube video ID in this flow.

Duplicate detection uses the YouTube video ID, not the submitted URL string.
Adding a duplicate interactively offers Play, Rename, or Cancel and never
downloads again. Noninteractive duplicate creation reports the existing
station and exits with status 6.

## Station lifecycle

### Adding a downloadable station

For `not_live` and `was_live` sources:

1. Inspect the source and validate its video ID.
2. Check for duplicate ID and station-name conflicts.
3. Download `bestaudio` without audio extraction or transcoding.
4. Let yt-dlp use its normal partial-download file, then accept the completed
   file only after yt-dlp exits successfully.
5. Record the final original extension, usually `.m4a` or `.webm`.
6. Atomically add the station to the registry.

An interrupted or failed download does not create a station. Leftover partial
files are safe to reuse or remove during a later retry, but are never treated
as playable station audio.

### Adding a live station

For `is_live`, `is_upcoming`, and `post_live` sources, the station is saved
without an audio file. Its most recent live status and inspection time are
stored.

- `is_live` can be played immediately.
- `is_upcoming` reports that the stream has not started.
- `post_live` reports that YouTube is still processing the replay.

Every live-station play request inspects the canonical URL again. If a previous
livestream now reports `was_live` or `not_live`, `traumajunkee-radio` downloads its best
original audio and atomically converts the record into a downloaded station.

### Recovering missing audio

If a downloaded station's managed audio file is missing, playback attempts one
fresh download from its canonical URL. The registry is updated only after the
replacement file succeeds. Other local-file failures return an actionable
error and preserve the station record.

### Rename and delete

Renaming changes only the station record. Audio filenames are based on the
YouTube video ID, so a rename never moves media.

Deleting an active station stops it first. Deletion then removes its station
record and, for a downloaded station, its managed audio file. Interactive
deletion requires confirmation. Noninteractive deletion requires `--yes`.
If the active player cannot be stopped safely, deletion fails without changing
the station. Resolved deletion targets must remain inside the managed audio
directory.

## Storage model

Persistent data uses the macOS application-support directory:

```text
~/Library/Application Support/traumajunkee-radio/
├── stations.json
├── audio/
│   └── VIDEO_ID.ORIGINAL_EXTENSION
└── mpv/
    └── watch_later/
```

Runtime data uses the macOS cache directory:

```text
~/Library/Caches/traumajunkee-radio/
├── current.json
├── mpv.sock
├── mpv.log
└── operation.lock
```

`TRAUMAJUNKEE_RADIO_DATA_DIR` and `TRAUMAJUNKEE_RADIO_CACHE_DIR` override these roots for tests
and controlled automation. The regular CLI help documents both overrides.

The station registry has a versioned top-level object:

```json
{
  "schema_version": 1,
  "stations": [
    {
      "youtube_id": "abcdefghijk",
      "name": "TES Morrowind Lo-Fi",
      "canonical_url": "https://www.youtube.com/watch?v=abcdefghijk",
      "kind": "downloaded",
      "live_status": "not_live",
      "audio_filename": "abcdefghijk.webm",
      "source_title": "Original YouTube title",
      "created_at": "2026-08-18T18:00:00Z",
      "updated_at": "2026-08-18T18:00:00Z",
      "last_checked_at": "2026-08-18T18:00:00Z"
    }
  ]
}
```

Live records set `kind` to `live` and `audio_filename` to `null`.
Application-owned paths stored in the registry are relative filenames, not
absolute paths.

Registry mutations hold an advisory operation lock, write a complete temporary
JSON file, flush it, and atomically replace `stations.json`. This prevents
concurrent agent or terminal invocations from corrupting state.

## Playback architecture

`traumajunkee-radio` does not remain running after a successful start. It launches one
detached `mpv` process with:

- Standard input disconnected.
- Standard output and standard error sent to `mpv.log`.
- A new process session so closing the launching terminal does not stop audio.
- Video disabled.
- A private Unix control socket.
- An isolated mpv configuration and watch-later directory.
- The station name supplied as the media title.
- macOS media-key handling enabled.

Downloaded stations use infinite file looping and mpv's save-position-on-quit
behavior. Stopping and later restarting a station resumes from its remembered
position. Live stations do not loop or resume; they join the current live
point. `mpv` resolves live YouTube URLs through its built-in yt-dlp hook using
an audio-only format preference.

The launching command waits until the mpv process and control socket respond.
It reports success and exits once control is available. It does not wait for
the entire playback session.

`pause`, `resume`, `status`, and `stop` use mpv's JSON IPC protocol. `stop`
sends a graceful quit command. Starting a new station holds the operation lock,
stops the existing controlled player, waits for its socket to disappear, and
then starts the replacement. This enforces exactly one active `traumajunkee-radio`
station.

Runtime state records the station ID, mpv process ID, socket path, and start
time. Every command probes the socket before trusting this record. Stale state
and socket files are cleaned up. A recorded process is never signaled by PID
alone; a fallback signal is allowed only after verifying that the current
process command contains the exact application-owned socket argument.

The mpv integration supplies macOS Control Center and menu-bar Now Playing
controls. `traumajunkee-radio` does not implement a separate graphical controller.

## Failure handling

- Missing dependencies name the missing executable and its Homebrew formula.
- Unsupported or playlist-only URLs fail before any station mutation.
- YouTube authentication, geographic, removed-video, and network errors retain
  yt-dlp's useful summary and add a concise `traumajunkee-radio` corrective message.
- Failed downloads never create completed station records.
- Failed player startup leaves no claimed active station.
- Upcoming and post-live sources return specific state messages.
- Stale runtime state is recoverable without Activity Monitor.
- Detailed mpv output remains available in the cache log.
- Help and error text always names the next useful command when one exists.

## Local Homebrew packaging

The Git repository lives at:

```text
/Users/adamwalton/Developer/traumajunkee-radio
```

It contains application source, tests, documentation, and
`Formula/traumajunkee-radio.rb`. The repository is registered as the local-only
`traumajunkee/radio` tap by using its filesystem path as the tap remote.
Nothing is pushed to GitHub or another server.

The formula is named `traumajunkee-radio`, installs one executable into Homebrew's
`bin`, and declares the four direct dependencies listed earlier. It installs
the Python source under the formula's `libexec` and writes a launcher bound to
the formula's `python@3.14` interpreter.

Local semantic-version tags, beginning with `v0.1.0`, identify installable
versions. The formula uses the corresponding local Git source tag and revision
so reinstall and upgrade behavior is reproducible.

## Verification strategy

### Unit tests

Python standard-library tests cover:

- Command parsing and interactive guards.
- Human and agent help completeness.
- YouTube ID canonicalization from yt-dlp metadata.
- Live-status classification and transitions.
- Duplicate ID and conflicting-name behavior.
- Exact, substring, token, typo, and ambiguous station matching.
- Atomic registry writes and schema validation.
- Managed-path deletion protection.
- Playback command construction.
- Runtime-state and stale-socket cleanup.
- Stable exit statuses and JSON serialization.

### Integration tests

Fake `yt-dlp`, `mpv`, and `fzf` executables validate complete flows without
network access, audio playback, or changes to the real application directory.
Tests cover add, duplicate, live-to-replay conversion, play, switch, pause,
resume, status, stop, rename, delete, missing audio recovery, and failure
rollback.

### Homebrew verification

- Audit the formula.
- Install from the local tap from source.
- Run the formula test.
- Verify `--version`, `--help`, and `--agent-help` through the installed binary.
- Uninstall and reinstall the formula.
- Confirm all declared runtime executables resolve from the installed command.

### Real macOS smoke tests

Using a single public downloadable video and one active or scheduled YouTube
livestream, verify:

- Original-format audio download and reuse.
- Full, shortened, parameterized, and playlist-bearing URLs resolve to one
  YouTube station ID.
- Live playback does not create an audio file.
- Playback detaches and survives shell return.
- macOS media controls show the station and control play and pause.
- `traumajunkee-radio stop` exits the player cleanly.
- Starting another station switches players.
- Downloaded audio loops.
- A stopped station resumes near its saved position.
- Interactive `fzf` behavior and noninteractive agent behavior both match the
  documented contract.

## Acceptance criteria

The first release is complete when:

1. The local tap installs `traumajunkee-radio` and all declared dependencies without a
   remote repository.
2. A user can add one ordinary YouTube video, return to the shell, and replay
   its cached original audio by fuzzy station name.
3. A user can add and play a YouTube livestream without downloading it.
4. Exactly one background player is active, and it can be paused, resumed,
   stopped, or replaced without Activity Monitor.
5. Downloaded stations loop and resume from their saved positions.
6. The interactive picker supports search, add, rename, delete, and stop.
7. An agent can discover and operate the entire supported interface using
   `--agent-help`, `--no-interactive`, plain list output, and JSON output.
8. Duplicate URL forms resolve to one YouTube ID and never redownload the same
   station.
9. Unit, integration, formula, and real macOS smoke checks pass.
