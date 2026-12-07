# Fixtures generated from Python 0.2.0

Everything under `golden/` was produced by running the Python 0.2.0 CLI (tag `v0.2.0`) against the fixture inputs in this directory. It is the parity evidence for ISC-8, ISC-9 and ISC-11: the TypeScript tests compare their own output to these files byte for byte.

| Path | What it is |
|---|---|
| `library/stations.json` | A schema 2 registry written by Python 0.2.0: six stations, covering a played station, a live station, a non-ASCII accent (`Café Jazz`), Japanese names, and a `.m4a` file. |
| `runtime/{playing,paused,starting}.json` | `current.json` files written by Python 0.2.0's runtime store. The tests serve a fake mpv socket that answers the pause query, so `playing` and `paused` differ only by that reply, and `starting` by the file's `state` field. |
| `cases.json` | The argument lists that were run: `--agent-help`, `--help`, every subcommand `--help`, `list`, `search` variants, and `status` in each state, each with `--json` and plain forms. |
| `golden/<id>.out` | The exact stdout bytes Python printed for that case. |
| `golden/index.json` | `{ id: { exit, stderr } }` for the same run. Every case exits 0 with empty stderr. |

How they were generated: each case ran in a fresh temp directory with `TRAUMAJUNKEE_RADIO_DATA_DIR` and `TRAUMAJUNKEE_RADIO_CACHE_DIR` pointing at it, `COLUMNS=80` and `NO_COLOR=1` (argparse wraps its help to the terminal width), the fixture registry copied in, and, for status cases, the runtime file copied in with a unix socket server standing in for mpv at the cache directory's `mpv.sock`. The generator was a throwaway script run once from the Python tree; it is not kept, because the Python code is not kept either. To regenerate, check out `v0.2.0`, run the CLI the same way for each case in `cases.json`, and write stdout to `golden/<id>.out`.

Do not edit the golden files by hand. If 0.3.0 changes output on purpose, say so in `PORTING.md` and regenerate from the new behavior.
