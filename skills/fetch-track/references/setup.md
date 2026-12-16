# External tools and release channels

Required tools are yt-dlp >=2024.08.01 and FFmpeg/ffprobe >=4.4. A tool on PATH that meets its minimum is used; otherwise the managed copy in the platform data directory's `fetch-track/bin`. yt-dlp is installed from its unpacked upstream build. FFmpeg and ffprobe use the platform package installer and may ask for system privileges. `--auto-install` replaces a managed one-file yt-dlp build, keeping it with a warning if the replacement fails. Only human terminals are asked before installing; agent and redirected runs need `dependencies install` or `--auto-install`.

`self update` defaults to the GitHub releases of `alexgorbatchev/fetch-track-cli`. To use another channel, set all three of `FETCH_TRACK_RUST_RELEASE_BASE_URL` (HTTPS, or HTTP on loopback), `FETCH_TRACK_RUST_RELEASE_OWNER`, and `FETCH_TRACK_RUST_RELEASE_REPO`. The channel must serve `/<owner>/<repo>/releases/latest` as a redirect to the tag and `/<owner>/<repo>/releases/download/<tag>/fetch-track_<version>_<os>_<arch>.tar.gz` (`.zip` on Windows; version without the leading `v`; os `linux`, `darwin`, `windows`; arch `amd64`, `arm64`) containing the `fetch-track` executable. An installed version at least as new succeeds without replacement.

`skill`, `--version`, and help need no network.
