# traumajunkee-radio

`traumajunkee-radio` is a personal macOS terminal radio library for single YouTube
videos and livestreams. Give a source a memorable station name once, then play
it later from an interactive menu or a direct terminal command.

Run it with no arguments and it stays open: pick a station, adjust playback,
add or rename something, and you land back on the menu each time. Quit when
you are done and the background player keeps going.

The installation also provides `tjradio` as a shorter alias. Every example
works with either command name.

Regular videos are downloaded once in YouTube's best available original audio
format and reused locally. Active livestreams are played directly and are not
downloaded. Playback runs through a detached `mpv` process, so the shell prompt
returns immediately. Starting another station stops the current one. Local
stations loop continuously and remember their last playback position.

## Install

Requirements: macOS, Node 20 or newer, and three command-line tools that do the
real work. `traumajunkee-radio` itself has no runtime dependencies.

```sh
npm install -g traumajunkee-radio
tjradio setup
```

`tjradio setup` checks for mpv, yt-dlp and fzf and, with your yes, installs
whichever are missing with one `brew install`. Add `--yes` to skip the question.
It never installs Homebrew itself (see https://brew.sh) and never runs from npm's
install step. Opening `tjradio` in a terminal with a tool missing offers the same
install before the menu. To do it by hand instead:

```sh
brew install mpv yt-dlp fzf
```

Confirm the installation:

```sh
traumajunkee-radio --version
tjradio --version
traumajunkee-radio --help
```

## First use

Run the command by itself:

```sh
traumajunkee-radio
```

The first-run message offers to add a station. Paste one YouTube video or
livestream URL, then enter the station name you want. `fzf` provides the
arrow-key and type-to-search picker.

You can also add a station directly:

```sh
traumajunkee-radio add 'https://youtu.be/VIDEO_ID?t=30' --name 'Morrowind Lo-Fi'
traumajunkee-radio add 'https://www.youtube.com/live/VIDEO_ID' --name 'Claude FM'
```

`yt-dlp` handles normal watch URLs, shortened `youtu.be` URLs, Shorts URLs,
live URLs, and sharing or tracking parameters. `traumajunkee-radio` saves a clean URL
based on the extracted YouTube video ID. Playlist processing is always
disabled. A URL must resolve to exactly one YouTube video or livestream.

## Commands

```text
traumajunkee-radio                              Open the interactive radio
traumajunkee-radio QUERY                        Find and play a saved station
traumajunkee-radio play QUERY                   Find and play a saved station
traumajunkee-radio add [URL] [--name NAME]      Add one video or livestream
traumajunkee-radio list [--json]                Print saved stations
traumajunkee-radio search QUERY [--json]        Find stations without playing one
traumajunkee-radio status [--json]              Print playback status
traumajunkee-radio pause                        Pause the active station
traumajunkee-radio resume                       Resume the active station
traumajunkee-radio restart                      Play the active station from the start
traumajunkee-radio stop                         Stop the active station
traumajunkee-radio rename QUERY [--name NAME]   Rename a station
traumajunkee-radio delete QUERY [--yes]         Delete a station and its local audio
traumajunkee-radio --help                       Print complete human help
traumajunkee-radio --agent-help                 Print the automation contract
traumajunkee-radio --version                    Print the installed version
tjradio ...                                     Short alias for the same CLI
```

Station lookup is case-insensitive and supports partial words and minor typos.
It works in any script, and accents are ignored, so `cafe` finds `Café Jazz` and
`東京` finds `東京 Lo-Fi`:

```sh
traumajunkee-radio morrow
traumajunkee-radio play 'Morrowind Lo-Fi'
traumajunkee-radio play --exact 'Morrowind Lo-Fi'
```

One matching result plays immediately. Several interactive matches open a
narrowed picker. A script or agent receives the candidate names and exit
status 4 instead of a guessed selection.

`traumajunkee-radio stop` is the clean way to end the detached player. It asks
`mpv` to quit, then escalates to SIGTERM and SIGKILL if the player does not go,
and reports success only once the process is gone. `pause`,
`resume`, `restart`, and `status` control or inspect it without finding a
process ID. `mpv` receives the station name as the media title and enables
macOS media-key handling.

`restart` returns a downloaded station to its beginning and clears any paused
state. A livestream has no beginning to return to, so it reports that instead
of guessing.

To look without listening:

```sh
traumajunkee-radio search lo-fi
traumajunkee-radio search lo-fi --json
```

A search that matches nothing prints nothing and still succeeds.

## The interactive radio

Running the command with no arguments opens a session rather than a one-shot
picker. Every action returns to the menu, and `Quit` or `Esc` ends the session
while leaving the background player alone.

```text
Now playing: starfield-lofigirl
arrows move  ·  type to search  ·  enter selects  ·  esc quits
ctrl-o pause or resume  ·  ctrl-r start over  ·  ctrl-s stop

Radio>
  Playback controls: starfield-lofigirl
  starfield-lofigirl
  morrowind-lofi
  claude-fm
  Add a station
  Rename a station
  Delete a station
  Quit
```

The list starts with the station you are playing, then the ones you played most
recently, then anything never played, alphabetically. Your actual rotation
floats to the top on its own.

There is no separate search screen because the menu is already one. Start
typing to narrow the list.

`Playback controls` opens a small submenu with Pause or Resume, Start over,
Stop, and Back. `Start over` appears for downloaded stations only. The three
accelerators in the header do the same work without the submenu, and nothing is
reachable only by shortcut.

The menu also includes Add, Rename, and Delete when they apply. Deleting a
station requires confirmation and also removes its managed audio.

Adding the same YouTube video ID again never downloads it twice. Interactive
use offers to play or rename the existing station. Noninteractive use reports
a conflict and exits with status 6.

An active live source remains a lightweight saved record. Each play checks its
current YouTube live state. When a finished stream becomes an available replay,
the next play downloads the audio and converts that record into a local station.

## Scripts and AI agents

Use the dedicated help surface before automating the command:

```sh
traumajunkee-radio --agent-help
```

It documents the stable output rules, JSON schemas, mutations, and exit
statuses. Agent and script commands should include `--no-interactive`:

```sh
traumajunkee-radio list --json
traumajunkee-radio --no-interactive search morrowind --json
traumajunkee-radio --no-interactive play --exact 'Morrowind Lo-Fi'
traumajunkee-radio status --json
traumajunkee-radio --no-interactive delete --exact 'Morrowind Lo-Fi' --yes
```

The station registry is at schema 2, which added `last_played_at`. An existing
schema 1 registry is read as-is and rewritten on the next change, so no manual
migration is needed.

Successful results go to standard output. Diagnostics go to standard error.
JSON mode prints exactly one JSON document with no decorative text.

## Files

Persistent data:

```text
~/Library/Application Support/traumajunkee-radio/stations.json
~/Library/Application Support/traumajunkee-radio/audio/
~/Library/Application Support/traumajunkee-radio/mpv/watch_later/
```

Runtime files and logs:

```text
~/Library/Caches/traumajunkee-radio/current.json
~/Library/Caches/traumajunkee-radio/mpv.sock
~/Library/Caches/traumajunkee-radio/mpv.log
~/Library/Caches/traumajunkee-radio/registry.lock
```

`registry.lock` keeps two commands from editing the registry at the same time.
It is held only briefly, never while a download runs, and a lock left behind by
a crashed command clears itself.

`TRAUMAJUNKEE_RADIO_DATA_DIR` and `TRAUMAJUNKEE_RADIO_CACHE_DIR` override those roots for testing
or an isolated library. The tool also looks for mpv, yt-dlp and fzf in `/opt/homebrew/bin` and
`/usr/local/bin` when they are not on `PATH`; `TRAUMAJUNKEE_RADIO_HOMEBREW_DIRS` (colon-separated)
changes those folders, and setting it empty turns that search off.

## Troubleshooting

If playback does not start, check the player log:

```sh
tail -n 100 "$HOME/Library/Caches/traumajunkee-radio/mpv.log"
```

Useful checks:

```sh
traumajunkee-radio status --json
node --version
brew list --versions fzf yt-dlp mpv
npm ls -g traumajunkee-radio
```

YouTube changes occasionally require a newer `yt-dlp`. Update the local
dependencies with `brew update` and `brew upgrade yt-dlp`.

If YouTube rejects a normal audio download with HTTP 403, the command retries
once through yt-dlp's token-free embedded client while preserving the original
audio format. Node.js is already required to run the command, so the fallback
needs nothing extra.
Videos whose owners disable embedding can still require a current YouTube
proof-of-origin solution; the final yt-dlp diagnostic is preserved in that
case.

If a saved downloaded file is missing, the next play inspects the canonical
source and downloads it again when the video is available. If a livestream is
upcoming or its replay is still processing, the command explains that state
and leaves the station unchanged.

## Uninstall

```sh
traumajunkee-radio stop
npm uninstall -g traumajunkee-radio
```

This removes the command. It does not delete your station registry or downloaded
audio, and it leaves `mpv`, `yt-dlp`, and `fzf` installed. Remove the
`~/Library/Application Support/traumajunkee-radio` and
`~/Library/Caches/traumajunkee-radio` folders separately if you no longer want that
personal data.

## Development

The command is TypeScript, compiled to plain Node 20 JavaScript with no runtime
dependencies. Development uses [Bun](https://bun.sh) for installs and tests;
the published package runs on Node alone.

```sh
bun install
bunx tsc --noEmit          # typecheck, strict mode
bun test                   # offline suite: no network, no real mpv, yt-dlp, or fzf
bun run build              # compile src/ to dist/
node dist/cli.js --version
```

To try the CLI from source against a throwaway library:

```sh
TRAUMAJUNKEE_RADIO_DATA_DIR=/tmp/tjr-data \
TRAUMAJUNKEE_RADIO_CACHE_DIR=/tmp/tjr-cache \
node dist/cli.js list --json
```

`tests/PORTING.md` maps the original Python test suite to the TypeScript one, and
`tests/fixtures/README.md` explains the golden files that pin the output to the
0.2.0 behavior.

## License

MIT
