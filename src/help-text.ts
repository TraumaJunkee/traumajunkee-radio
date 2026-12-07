// Exact text of the Python 0.2.0 --help and --agent-help. tests/help.test.ts pins both to golden files.

export const HUMAN_DESCRIPTION = `Play named YouTube audio stations from the terminal.

A station is one saved YouTube video or livestream. Regular videos are
downloaded once in their best original audio format. Active livestreams are
played directly. Playback runs in the background through mpv and appears in
macOS media controls.

Running the command with no arguments opens an interactive radio that returns
to its menu after every action. Quitting the menu leaves playback running.
`;

export const HUMAN_EPILOG = `Common forms:
  traumajunkee-radio                         Open the interactive radio
  traumajunkee-radio QUERY                   Find and play a saved station
  traumajunkee-radio add URL --name NAME     Save one video or livestream
  traumajunkee-radio list [--json]           Print saved stations
  traumajunkee-radio search QUERY            Find stations without playing one
  traumajunkee-radio restart                 Play the current station from the start
  traumajunkee-radio stop                    Stop controlled playback

The shorter command tjradio is an alias with the same commands and behavior.

Lookup is case-insensitive and supports partial words and minor typos. Use
play --exact NAME when an exact name is required. Starting a station stops the
currently controlled station. Downloaded stations loop and remember position.

In the interactive radio, type to search the station list and press enter to
play. Stations are listed with the current one first, then the most recently
played. Playback controls sit at the top of the menu whenever something is
playing, and these accelerators do the same work:

  ctrl-o   pause or resume
  ctrl-r   start over, for downloaded stations
  ctrl-s   stop

Examples:
  traumajunkee-radio add 'https://youtu.be/VIDEO_ID?t=30' --name 'Morrowind Lo-Fi'
  traumajunkee-radio 'morrowind'
  traumajunkee-radio add 'https://www.youtube.com/live/VIDEO_ID' --name 'Claude FM'
  traumajunkee-radio pause
  traumajunkee-radio resume
  traumajunkee-radio search 'lo-fi'
  traumajunkee-radio delete 'Morrowind Lo-Fi' --yes

Data:  ~/Library/Application Support/traumajunkee-radio/
Cache: ~/Library/Caches/traumajunkee-radio/
Log:   ~/Library/Caches/traumajunkee-radio/mpv.log

Exit statuses: 0 success, 1 internal error, 2 usage or unsupported input,
3 not found, 4 ambiguous query, 5 dependency/source/playback failure,
6 duplicate or conflict, 7 confirmation required.

For a stable noninteractive contract, JSON schemas, and automation examples,
run: traumajunkee-radio --agent-help
`;

export const AGENT_HELP = `traumajunkee-radio automation and agent interface

The installed alias tjradio accepts the same arguments and follows this same
automation contract. Examples use the full command name for clarity.

Always add --no-interactive to commands run by an AI agent, script, or tool.
It guarantees that traumajunkee-radio will not open fzf, read a prompt, or request
confirmation.

Read-only discovery
  traumajunkee-radio list
      Prints one station name per line. An empty library prints nothing.

  traumajunkee-radio list --json
      Prints one JSON document in registry order:
      {"schema_version": 2, "stations": [STATION, ...]}

      STATION is:
      {"youtube_id": STRING, "name": STRING, "canonical_url": STRING,
       "kind": "downloaded|live", "live_status": STRING,
       "audio_filename": null|STRING, "source_title": STRING,
       "created_at": RFC3339_STRING, "updated_at": RFC3339_STRING,
       "last_checked_at": RFC3339_STRING,
       "last_played_at": null|RFC3339_STRING}

      last_played_at arrived with schema 2 and is null until a station plays.
      A schema 1 registry on disk is read and upgraded automatically.

  traumajunkee-radio search QUERY [--exact]
      Prints the names matching QUERY, one per line, without starting
      playback. No match prints nothing and still exits 0.

  traumajunkee-radio search QUERY --json
      Prints one JSON document:
      {"schema_version": 2, "query": STRING, "stations": [STATION, ...]}

  traumajunkee-radio status --json
      Prints one JSON document:
      {"state": "stopped|starting|playing|paused",
       "station": null|{"youtube_id": STRING, "name": STRING,
                         "kind": "downloaded|live"},
       "paused": BOOLEAN, "started_at": null|RFC3339_STRING}

Background playback control
  traumajunkee-radio --no-interactive play QUERY
  traumajunkee-radio --no-interactive play --exact NAME
  traumajunkee-radio --no-interactive pause
  traumajunkee-radio --no-interactive resume
  traumajunkee-radio --no-interactive restart
  traumajunkee-radio --no-interactive stop

restart plays the controlled station from its beginning and clears any paused
state. A live station has no start to return to, so restart exits 5 with a
diagnostic instead. Check "kind" in status --json first when it matters.

play returns after starting detached mpv. Starting a station stops the prior
controlled player. If a fuzzy query is ambiguous, stdout contains one matching
station name per line and the command exits 4. Use --exact after discovering
the desired name when deterministic selection matters.

Mutating commands
  traumajunkee-radio --no-interactive add URL --name NAME
  traumajunkee-radio --no-interactive rename QUERY --name NEW_NAME
  traumajunkee-radio --no-interactive delete QUERY --yes

add accepts exactly one YouTube video or livestream URL. yt-dlp handles watch,
youtu.be, shorts, and live URLs, including sharing and tracking parameters.
Playlist processing is disabled. Downloadable audio is stored locally; an
active livestream is not downloaded. delete removes the station and any
managed audio. The explicit --yes flag is mandatory for noninteractive delete.
HTTP 403 downloads are retried once with yt-dlp's token-free embedded client.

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
  traumajunkee-radio --no-interactive list --json
  traumajunkee-radio --no-interactive add 'https://youtu.be/VIDEO_ID' --name 'Focus'
  traumajunkee-radio --no-interactive search focus --json
  traumajunkee-radio --no-interactive play --exact 'Focus'
  traumajunkee-radio --no-interactive status --json
  traumajunkee-radio --no-interactive restart
  traumajunkee-radio --no-interactive stop
`;
