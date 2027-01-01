Fetch Track’s browser interface searches for tracks and saves downloads directly to a server folder. Use it with a mounted music library to make the files available to Music Assistant.

![Fetch Track download workspace](glossary/site/screens/download-workspace.webp)

## Quick start

With Bun 1.5 or newer and the `fetch-track` executable and its dependencies on `PATH`, start the web server from this directory.

```sh
bun install --frozen-lockfile
bun run build
mkdir -p "$PWD/music"
FETCH_TRACK_OUTPUT_DIR="$PWD/music" bun run start
```

Open [localhost:3000](http://127.0.0.1:3000). Enter an artist and track name or a direct URL. **Find versions** returns ranked matches you can select individually. **Download track** picks a match automatically or downloads the direct URL. YouTube video links with playlist parameters download one video. Playlist-only URLs are unsupported.

## Configuration

| Environment variable       | Behavior                                                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FETCH_TRACK_OUTPUT_DIR`   | Required absolute path to an existing, writable directory. In a container, set this to the container path of the music library mount, such as `/music`.                                                               |
| `FETCH_TRACK_BIN`          | Executable on `PATH` or an absolute path to a compatible binary. Defaults to `fetch-track`.                                                                                                                           |
| `PORT`                     | HTTP port. Defaults to `3000`.                                                                                                                                                                                        |
| `FETCH_TRACK_WEB_PASSWORD` | Setting a password enables HTTP Basic authentication for `admin` and binds to all interfaces. The server binds to loopback without a password. Use HTTPS at the reverse proxy and preserve the original request host. |

Audio files stay in the destination folder. The activity list shows jobs submitted from the current page. Reloading clears that list while submitted jobs continue running on the server. Search, verification, and metadata options apply to each job. Verbose and debug diagnostics go to server logs.

Open `/glossary/index.html` on the running server for a visual guide to the panels and controls.
