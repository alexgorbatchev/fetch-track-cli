# Commands and flags

- `fetch-track [QUERY]...` acquires artist/title text or a URL, joining the tokens with spaces; no query prints help. Acquisition flags go before any subcommand.
- `fetch-track track verify [TARGET]...` (top-level alias `verify`) inspects a file or URL and accepts `--min-bandwidth-khz`; `fetch-track track` alone requires a verb.
- `fetch-track dependencies` (alias `deps`) runs `fetch-track dependencies check`, which fails if a tool is unsatisfied. `fetch-track dependencies install [DEPENDENCY]...` (aliases `add`, `get`) installs the named or all unsatisfied tools; without names it also replaces a managed one-file yt-dlp build. `fetch-track dependencies update [DEPENDENCY]...` (alias `upgrade`) updates the named or all tools. DEPENDENCY is `yt-dlp`, `ffmpeg`, or `ffprobe`.
- `fetch-track self update` (top-level aliases `upgrade`, `self-update`, `update-self`) replaces the executable from the release channel; `fetch-track self` alone requires a verb.
- `fetch-track help [COMMAND]...` prints root or command help. `fetch-track completion <shell>` prints a completion script. `fetch-track skill` prints the install pointer offline; `fetch-track skill install <dir>` fetches the skill with Git into `<dir>/fetch-track`, which must not exist.

| Acquisition flag | Type, default and behavior |
| :--- | :--- |
| `--out-dir`, `-o` | string, default `.`; output directory. |
| `--sources`, `-s` | string, default `youtube,soundcloud`; comma-separated `youtube`, `soundcloud`, `bandcamp`. A failing source is ignored while another returns results. |
| `--skip-verify` | bool, default false; skip audio analysis. |
| `--skip-metadata`, `--no-metadata` | bool, default false; skip lookup, artwork, and tagging. |
| `--interactive`, `-i` | bool, default false; choose a candidate in a human terminal. The choice is not replaced if it fails. |
| `--no-cache` | bool, default false; bypass cache reads and writes. |
| `--list-candidates` | bool, default false; print ranked candidates as JSON with status `candidates` without downloading. For a URL, also searches for other uploads. |
| `--candidate-url` | string, unset; repeat the search and download only this candidate; fails if it is no longer listed. |
| `--min-bandwidth-khz` | float64, default `19.0`; minimum bandwidth in kHz. Also on `track verify`. |
| `--confirm-fingerprint` | bool, default `true`; disable with `--confirm-fingerprint=false`. Rejects a query download recognized as another recording and tries the next candidate; unrecognized audio and URL input are accepted. |
| `--js-runtime` | string, default `auto`; yt-dlp runtime: `auto` (first of deno, node, bun, quickjs on PATH), `deno`, `node`, `bun`, `quickjs`, or `none`. |
| `--progress-target` | string, unset; NDJSON destination URI. |
| `--progress-socket` | string, unset; Unix socket path (a URI keeps its transport). |
| `--job-id` | string, unset; `job_id` for progress events. |

| Global flag | Type, default and behavior |
| :--- | :--- |
| `--json` | bool, default false; JSON result on stdout. |
| `--auto-install` | bool, default false; install unsatisfied tools without asking. |
| `--verbose`, `-v` | bool, default false; detailed diagnostics. |
| `--debug` | bool, default false; diagnostics prefixed with elapsed milliseconds. |
| `--version` | bool, default false; raw version and newline. |
| `--help`, `-h` | bool, default false; help for the selected command. |

A direct HTTP(S) URL, or a bare known source domain, downloads exactly that URL with any yt-dlp extractor; search results replace it only through `--interactive` or `--candidate-url`. A query falls back to the next ranked candidate when a download fails.
