# Commands and flags

| Command | Arguments and behavior |
| :--- | :--- |
| `fetch-track` | `[QUERY]...`, joined by spaces; artist/title text or URL. No query shows help. |
| `fetch-track track` | Verification subject; a verb is required. |
| `fetch-track track verify` | `[TARGET]...`, joined by spaces; local file or URL. Accepts `--min-bandwidth-khz`. A missing target fails. Top-level `verify` is an alias. |
| `fetch-track dependencies` | Check versions, equivalent to `dependencies check`. Alias `deps`. |
| `fetch-track dependencies check` | Report installed and minimum versions; fail if unsatisfied. |
| `fetch-track dependencies install` | Optional `[DEPENDENCY]...`; named tools or all unsatisfied tools; without names it also replaces a managed one-file yt-dlp build. Aliases `add` and `get`. |
| `fetch-track dependencies update` | Optional `[DEPENDENCY]...`; named tools or all tools. Alias `upgrade`. |
| `fetch-track self` | Executable maintenance subject; a verb is required. |
| `fetch-track self update` | Replace executable from the configured or canonical GitHub release channel. Top-level `upgrade`, `self-update` and `update-self` are aliases. |
| `fetch-track skill` | Print exact canonical installation pointer offline. |
| `fetch-track skill install <dir>` | Fetch the canonical skill with Git into `<dir>/fetch-track`. The destination must not exist. |
| `fetch-track completion <shell>` | Write a script to stdout for bash, elvish, fish, powershell, or zsh. |
| `fetch-track help` | Optional `[COMMAND]...`; show command help. |

DEPENDENCY values are `yt-dlp`, `ffmpeg`, and `ffprobe`.

Clap also generates these help paths; each displays help for the named command without running it:

- `fetch-track help track`; `fetch-track help track verify`.
- `fetch-track help dependencies`; `fetch-track help dependencies check`; `fetch-track help dependencies install`; `fetch-track help dependencies update`.
- `fetch-track help self`; `fetch-track help self update`; `fetch-track help skill`; `fetch-track help skill install`; `fetch-track help completion`; `fetch-track help help`.
- `fetch-track track help`; `fetch-track track help verify`; `fetch-track track help help`.
- `fetch-track dependencies help`; `fetch-track dependencies help check`; `fetch-track dependencies help install`; `fetch-track dependencies help update`; `fetch-track dependencies help help`.
- `fetch-track self help`; `fetch-track self help update`; `fetch-track self help help`.

| Acquisition flag | Type, default and behavior |
| :--- | :--- |
| `--out-dir`, `-o` | string, default `.`; DIRECTORY receives output. |
| `--sources`, `-s` | string, default `youtube,soundcloud`; SOURCES is a comma-separated list of `youtube`, `soundcloud` and `bandcamp`. A source that fails is ignored while another returns results. |
| `--skip-verify` | bool, default false; skip audio analysis. |
| `--skip-metadata`, `--no-metadata` | bool, default false; skip lookup, artwork and tagging. |
| `--interactive`, `-i` | bool, default false; choose from candidates in a human terminal. |
| `--no-cache` | bool, default false; bypass cache reads and writes. |
| `--list-candidates` | bool, default false; print ranked candidates as JSON with status `candidates`, without downloading. For a URL, also searches the sources for other uploads. |
| `--candidate-url` | string, unset; repeat the search and download only the candidate with this URL. Fails when it is no longer listed. |
| `--min-bandwidth-khz` | float64, default `19.0`; minimum audio bandwidth in kHz (Opus also needs 145 kbps measured average at 19 kHz and above). Also available on `track verify`. |
| `--confirm-fingerprint` | bool, default `true`; `--confirm-fingerprint=false` disables it. Recognizes each query download with Shazam or AcoustID and tries the next candidate when it is another recording. Unrecognized audio is accepted, and URL input is not checked. |
| `--js-runtime` | string, default `auto`; RUNTIME for yt-dlp: `auto` (first of deno, node, bun, quickjs on PATH), `deno`, `node`, `bun`, `quickjs`, or `none`. |
| `--progress-target` | string, unset; URI selects NDJSON destination. |
| `--progress-socket` | string, unset; PATH selects a Unix socket, and a target URI keeps its transport. |
| `--job-id` | string, unset; job identifier included in structured progress events. |

| Global flag | Type, default and behavior |
| :--- | :--- |
| `--json` | bool, default false; print machine-readable JSON result to stdout. |
| `--auto-install` | bool, default false; install unsatisfied tools without application confirmation. |
| `--verbose`, `-v` | bool, default false; print detailed diagnostics. |
| `--debug` | bool, default false; print detailed diagnostics prefixed with elapsed milliseconds. |
| `--version` | bool, default false; print raw package version and newline. |
| `--help`, `-h` | bool, default false; print the selected command's help. |

Direct HTTP(S) URLs can use any extractor supported by yt-dlp, including Bandcamp. Bare known source domains are recognized as URLs. A direct URL downloads that URL; search results never replace it unless `--interactive` or `--candidate-url` chooses one. A query falls back to the next ranked candidate when a download fails. An interactive choice requires human mode and a terminal, and is not replaced on failure. Existing files are never overwritten: a taken name gets ` (1)`, ` (2)` and so on.

`AGENT=1` enables plain agent output and a skill alert at the start of help. Human mode uses an ASCII spinner on stderr when verbose mode is disabled. Global flags may appear on subject commands. Root acquisition flags belong before any subject command.
