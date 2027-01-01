import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseConfig } from "../parseConfig.ts";
import { captureThrownMessage } from "./helpers.ts";

const mountedMusicDirectory = join(tmpdir(), "fetch-track-music");

describe("parseConfig", () => {
  test("uses defaults for an absolute output directory", () => {
    expect(parseConfig({ FETCH_TRACK_OUTPUT_DIR: mountedMusicDirectory })).toEqual({
      outputDirectory: resolve(mountedMusicDirectory),
      fetchTrackBin: "fetch-track",
      port: 3000,
      password: undefined,
    });
  });

  test("parses explicit configuration and keeps the password verbatim", () => {
    expect(
      parseConfig({
        FETCH_TRACK_OUTPUT_DIR: "/mounted/music/../music",
        FETCH_TRACK_BIN: " /usr/local/bin/fetch-track-next ",
        PORT: "8080",
        FETCH_TRACK_WEB_PASSWORD: " secret ",
      }),
    ).toEqual({
      outputDirectory: "/mounted/music",
      fetchTrackBin: "/usr/local/bin/fetch-track-next",
      port: 8080,
      password: " secret ",
    });
  });

  test("treats blank optional values as unset", () => {
    expect(
      parseConfig({
        FETCH_TRACK_OUTPUT_DIR: "/music",
        FETCH_TRACK_BIN: " ",
        FETCH_TRACK_WEB_PASSWORD: "",
      }),
    ).toEqual({
      outputDirectory: "/music",
      fetchTrackBin: "fetch-track",
      port: 3000,
      password: undefined,
    });
  });

  test("rejects a missing output directory", () => {
    expect(captureThrownMessage(() => parseConfig({}))).toBe(
      "FETCH_TRACK_OUTPUT_DIR: Invalid input: expected string, received undefined",
    );
  });

  test("rejects a relative output directory", () => {
    expect(captureThrownMessage(() => parseConfig({ FETCH_TRACK_OUTPUT_DIR: "music" }))).toBe(
      "FETCH_TRACK_OUTPUT_DIR: FETCH_TRACK_OUTPUT_DIR must be an absolute path",
    );
  });

  test("rejects invalid ports", () => {
    expect(captureThrownMessage(() => parseConfig({ FETCH_TRACK_OUTPUT_DIR: "/music", PORT: "abc" }))).toBe(
      "PORT: PORT must be an integer from 1 to 65535",
    );
    expect(captureThrownMessage(() => parseConfig({ FETCH_TRACK_OUTPUT_DIR: "/music", PORT: "70000" }))).toBe(
      "PORT: PORT must be an integer from 1 to 65535",
    );
  });
});
