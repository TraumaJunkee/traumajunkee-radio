# tjr-radio

`tjr-radio` is a personal macOS terminal radio library for single YouTube
videos and livestreams. Give a source a memorable station name once, then play
it later from an arrow-key picker or a direct terminal command.

Regular videos are downloaded once in YouTube's best available original audio
format and reused locally. Active livestreams are played directly and are not
downloaded. Playback runs through a detached `mpv` process, so the shell prompt
returns immediately. Starting another station stops the current one. Local
stations loop continuously and remember their last playback position.

This is a local, personal Homebrew formula. The repository is not intended to
be uploaded as a public tap.

## Install

The local tap installs Python, `fzf`, `yt-dlp`, and `mpv` as formula
dependencies:

```sh
brew tap traumajunkee/radio /Users/adamwalton/Developer/tjr-radio
brew install traumajunkee/radio/tjr-radio
```

Confirm the installation:

```sh
tjr-radio --version
tjr-radio --help
```

## First use

Run the command by itself:

```sh
tjr-radio
```

The first-run message offers to add a station. Paste one YouTube video or
livestream URL, then enter the station name you want. `fzf` provides the
arrow-key and type-to-search picker.

You can also add a station directly:

```sh
tjr-radio add 'https://youtu.be/VIDEO_ID?t=30' --name 'Morrowind Lo-Fi'
tjr-radio add 'https://www.youtube.com/live/VIDEO_ID' --name 'Claude FM'
```

`yt-dlp` handles normal watch URLs, shortened `youtu.be` URLs, Shorts URLs,
live URLs, and sharing or tracking parameters. `tjr-radio` saves a clean URL
based on the extracted YouTube video ID. Playlist processing is always
disabled. A URL must resolve to exactly one YouTube video or livestream.

## Commands

```text
tjr-radio                              Open the interactive picker
tjr-radio QUERY                        Find and play a saved station
tjr-radio play QUERY                   Find and play a saved station
tjr-radio add [URL] [--name NAME]      Add one video or livestream
tjr-radio list [--json]                Print saved stations
tjr-radio status [--json]              Print playback status
tjr-radio pause                        Pause the active station
tjr-radio resume                       Resume the active station
tjr-radio stop                         Stop the active station
tjr-radio rename QUERY [--name NAME]   Rename a station
tjr-radio delete QUERY [--yes]         Delete a station and its local audio
tjr-radio --help                       Print complete human help
tjr-radio --agent-help                 Print the automation contract
tjr-radio --version                    Print the installed version
```

Station lookup is case-insensitive and supports partial words and minor typos:

```sh
tjr-radio morrow
tjr-radio play 'Morrowind Lo-Fi'
tjr-radio play --exact 'Morrowind Lo-Fi'
```

One matching result plays immediately. Several interactive matches open a
narrowed picker. A script or agent receives the candidate names and exit
status 4 instead of a guessed selection.

`tjr-radio stop` is the clean way to end the detached player. `pause`,
`resume`, and `status` control or inspect it without finding a process ID.
`mpv` receives the station name as the media title and enables macOS media-key
handling.

## Interactive library management

The main picker includes Add, Rename, Delete, and Stop actions when they apply.
Deleting a station requires confirmation and also removes its managed audio.

Adding the same YouTube video ID again never downloads it twice. Interactive
use offers to play or rename the existing station. Noninteractive use reports
a conflict and exits with status 6.

An active live source remains a lightweight saved record. Each play checks its
current YouTube live state. When a finished stream becomes an available replay,
the next play downloads the audio and converts that record into a local station.

## Scripts and AI agents

Use the dedicated help surface before automating the command:

```sh
tjr-radio --agent-help
```

It documents the stable output rules, JSON schemas, mutations, and exit
statuses. Agent and script commands should include `--no-interactive`:

```sh
tjr-radio list --json
tjr-radio --no-interactive play --exact 'Morrowind Lo-Fi'
tjr-radio status --json
tjr-radio --no-interactive delete --exact 'Morrowind Lo-Fi' --yes
```

Successful results go to standard output. Diagnostics go to standard error.
JSON mode prints exactly one JSON document with no decorative text.

## Files

Persistent data:

```text
~/Library/Application Support/tjr-radio/stations.json
~/Library/Application Support/tjr-radio/audio/
~/Library/Application Support/tjr-radio/mpv/watch_later/
```

Runtime files and logs:

```text
~/Library/Caches/tjr-radio/current.json
~/Library/Caches/tjr-radio/mpv.sock
~/Library/Caches/tjr-radio/mpv.log
```

`TJR_RADIO_DATA_DIR` and `TJR_RADIO_CACHE_DIR` override those roots for testing
or an isolated library.

## Troubleshooting

If playback does not start, check the player log:

```sh
tail -n 100 "$HOME/Library/Caches/tjr-radio/mpv.log"
```

Useful checks:

```sh
tjr-radio status --json
brew list --versions tjr-radio fzf yt-dlp mpv python@3.14
brew test traumajunkee/radio/tjr-radio
```

YouTube changes occasionally require a newer `yt-dlp`. Update the local
dependencies with `brew update` and `brew upgrade yt-dlp`.

If a saved downloaded file is missing, the next play inspects the canonical
source and downloads it again when the video is available. If a livestream is
upcoming or its replay is still processing, the command explains that state
and leaves the station unchanged.

## Uninstall

```sh
tjr-radio stop
brew uninstall tjr-radio
brew untap traumajunkee/radio
```

Homebrew removes the command and its formula dependencies when appropriate. It
does not delete your station registry or downloaded audio. Remove the
`~/Library/Application Support/tjr-radio` and
`~/Library/Caches/tjr-radio` folders separately if you no longer want that
personal data.

## Development

The application uses only the Python standard library. Run the offline suite
from the repository root:

```sh
PYTHONPATH=src python3 -m unittest discover -s tests -v
python3 -m compileall -q src tests
```

## License

MIT
