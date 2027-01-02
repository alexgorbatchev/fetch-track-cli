# syntax=docker/dockerfile:1

FROM mwader/static-ffmpeg:9.1@sha256:dd09509d8c2152bfa601c8c20e3dd166bde906d37951b9f7e8bbd922267f5ac9 AS ffmpeg

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS cli-build
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates clang git libc6-dev \
    && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:634709a5df3dcea0b6922ad6d48c426cfe92987f1457c4a13e678ab4915cf1ab \
    https://github.com/anomalyco/blood/releases/download/v0.0.30/blood-0.0.30-linux-x86_64.tar.gz \
    /tmp/blood.tar.gz
RUN mkdir /opt/blood \
    && tar -xzf /tmp/blood.tar.gz -C /opt/blood
ENV PATH=/opt/blood:$PATH
WORKDIR /src
COPY package.blood package.lock ./
RUN blood pkg fetch
COPY *.blood ./
RUN mkdir -p bin && blood --frozen build -o bin/fetch-track

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS yt-dlp
RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && rm -rf /var/lib/apt/lists/*
ADD --checksum=sha256:37490532c844b62736f0625b355ef7af7f9006ffc7a7fcb51a4a0edd07294367 \
    https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp_linux.zip \
    /tmp/yt-dlp.zip
RUN mkdir /opt/yt-dlp \
    && unzip -q /tmp/yt-dlp.zip -d /opt/yt-dlp \
    && mv /opt/yt-dlp/yt-dlp_linux /opt/yt-dlp/yt-dlp

FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS web-build
WORKDIR /web
COPY web/package.json web/bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
COPY web/ ./
RUN bun run build \
    && bun install --production --frozen-lockfile

FROM oven/bun:1.5.0-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS runtime
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/
COPY --from=cli-build /src/bin/fetch-track /usr/local/bin/
COPY --from=yt-dlp /opt/yt-dlp /opt/yt-dlp
ENV PATH=/opt/yt-dlp:$PATH \
    NODE_ENV=production \
    PORT=3000 \
    FETCH_TRACK_BIN=fetch-track \
    FETCH_TRACK_OUTPUT_DIR=/music

WORKDIR /app/web
COPY --from=web-build /web/package.json ./
COPY --from=web-build /web/node_modules ./node_modules
COPY --from=web-build /web/server ./server
COPY --from=web-build /web/dist ./dist
RUN install -d -o bun -g bun -m 0775 /music
USER bun
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["bun", "-e", "const response = await fetch('http://127.0.0.1:' + process.env.PORT + '/healthz'); process.exit(response.ok ? 0 : 1)"]
CMD ["bun", "run", "start"]
