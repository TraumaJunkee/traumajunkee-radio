HUMAN_DESCRIPTION = """\
Play named YouTube audio stations from the terminal.

A station is one saved YouTube video or livestream. Regular videos are
downloaded once in their best original audio format. Active livestreams are
played directly. Playback runs in the background through mpv and appears in
macOS media controls.
"""


HUMAN_EPILOG = """\
Common forms:
  tjr-radio                         Open the interactive station picker
  tjr-radio QUERY                   Find and play a saved station
  tjr-radio add URL --name NAME     Save one video or livestream
  tjr-radio list [--json]           Print saved stations
  tjr-radio stop                    Stop controlled playback

Lookup is case-insensitive and supports partial words and minor typos. Use
play --exact NAME when an exact name is required. Starting a station stops the
currently controlled station. Downloaded stations loop and remember position.

Examples:
  tjr-radio add 'https://youtu.be/VIDEO_ID?t=30' --name 'Morrowind Lo-Fi'
  tjr-radio 'morrowind'
  tjr-radio add 'https://www.youtube.com/live/VIDEO_ID' --name 'Claude FM'
  tjr-radio pause
  tjr-radio resume
  tjr-radio delete 'Morrowind Lo-Fi' --yes

Data:  ~/Library/Application Support/tjr-radio/
Cache: ~/Library/Caches/tjr-radio/
Log:   ~/Library/Caches/tjr-radio/mpv.log

Exit statuses: 0 success, 1 internal error, 2 usage or unsupported input,
3 not found, 4 ambiguous query, 5 dependency/source/playback failure,
6 duplicate or conflict, 7 confirmation required.

For a stable noninteractive contract, JSON schemas, and automation examples,
run: tjr-radio --agent-help
"""


AGENT_HELP = """\
tjr-radio automation and agent interface

Always add --no-interactive to commands run by an AI agent, script, or tool.
It guarantees that tjr-radio will not open fzf, read a prompt, or request
confirmation.

Read-only discovery
  tjr-radio list
      Prints one station name per line. An empty library prints nothing.

  tjr-radio list --json
      Prints one JSON document:
      {"schema_version": 1, "stations": [STATION, ...]}

  tjr-radio status --json
      Prints one JSON document:
      {"state": "stopped|starting|playing|paused",
       "station": null|{"youtube_id": STRING, "name": STRING,
                         "kind": "downloaded|live"},
       "paused": BOOLEAN, "started_at": null|RFC3339_STRING}

Background playback control
  tjr-radio --no-interactive play QUERY
  tjr-radio --no-interactive play --exact NAME
  tjr-radio --no-interactive pause
  tjr-radio --no-interactive resume
  tjr-radio --no-interactive stop

play returns after starting detached mpv. Starting a station stops the prior
controlled player. If a fuzzy query is ambiguous, stdout contains one matching
station name per line and the command exits 4. Use --exact after discovering
the desired name when deterministic selection matters.

Mutating commands
  tjr-radio --no-interactive add URL --name NAME
  tjr-radio --no-interactive rename QUERY --name NEW_NAME
  tjr-radio --no-interactive delete QUERY --yes

add accepts exactly one YouTube video or livestream URL. yt-dlp handles watch,
youtu.be, shorts, and live URLs, including sharing and tracking parameters.
Playlist processing is disabled. Downloadable audio is stored locally; an
active livestream is not downloaded. delete removes the station and any
managed audio. The explicit --yes flag is mandatory for noninteractive delete.

Output rules
  Successful results go to stdout. Diagnostics and progress go to stderr.
  In --json mode, stdout is exactly one JSON document with no decoration.
  Help commands are read-only and never create application directories.

Exit statuses
  0  success
  1  internal storage or unexpected application failure
  2  invalid usage or unsupported input
  3  station or active player not found
  4  ambiguous station query
  5  dependency, YouTube, download, or playback failure
  6  duplicate station or conflicting name
  7  destructive action missing explicit confirmation

Copyable agent sequence
  tjr-radio --no-interactive list --json
  tjr-radio --no-interactive add 'https://youtu.be/VIDEO_ID' --name 'Focus'
  tjr-radio --no-interactive play --exact 'Focus'
  tjr-radio --no-interactive status --json
  tjr-radio --no-interactive stop
"""
