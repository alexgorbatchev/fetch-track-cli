import { describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { runFetchTrackJob } from "../runFetchTrackJob.ts";
import type { IJobProgressUpdate } from "../types.ts";
import {
  factory_jobRequest,
  fixture_candidatesResultJson,
  fixture_candidatesScript,
  fixture_downloadResultJson,
  fixture_downloadScript,
  fixture_failureScript,
  fixture_hangingScript,
  fixture_invalidJsonScript,
} from "./fixtures";
import { createTestDirectory, writeExecutable } from "./helpers.ts";

describe("runFetchTrackJob", () => {
  test("streams progress updates and returns the automatic JSON result", async () => {
    const directory = await createTestDirectory("run");
    const outputDirectory = join(directory, "music");
    await mkdir(outputDirectory, { recursive: true });
    const fetchTrackBin = await writeExecutable(join(directory, "fetch-track"), fixture_downloadScript);
    const updates: IJobProgressUpdate[] = [];
    const outcome = await runFetchTrackJob({
      fetchTrackBin,
      outputDirectory,
      request: factory_jobRequest("download"),
      jobId: "job-1",
      timeoutMs: 5000,
      killGraceMs: 100,
      onProgress: (update) => updates.push(update),
    });
    expect(outcome).toEqual({ isSuccess: true, result: JSON.parse(fixture_downloadResultJson) });
    expect(updates).toEqual([
      { percent: 20, message: "searching sources" },
      { percent: 30, message: "Candidate selected: Fixture Track" },
      { percent: 50, message: "downloading" },
      { percent: 100, message: "track acquisition complete" },
    ]);
  });

  test("returns candidate results", async () => {
    const directory = await createTestDirectory("run-candidates");
    const outputDirectory = join(directory, "music");
    await mkdir(outputDirectory, { recursive: true });
    const fetchTrackBin = await writeExecutable(join(directory, "fetch-track"), fixture_candidatesScript);
    const outcome = await runFetchTrackJob({
      fetchTrackBin,
      outputDirectory,
      request: factory_jobRequest("candidates"),
      jobId: "job-2",
      timeoutMs: 5000,
      killGraceMs: 100,
      onProgress: () => undefined,
    });
    expect(outcome).toEqual({ isSuccess: true, result: JSON.parse(fixture_candidatesResultJson) });
  });

  test("reports the CLI error message from a failed run", async () => {
    const directory = await createTestDirectory("run-failure");
    const outputDirectory = join(directory, "music");
    await mkdir(outputDirectory, { recursive: true });
    const fetchTrackBin = await writeExecutable(join(directory, "fetch-track"), fixture_failureScript);
    const updates: IJobProgressUpdate[] = [];
    const outcome = await runFetchTrackJob({
      fetchTrackBin,
      outputDirectory,
      request: factory_jobRequest("download"),
      jobId: "job-3",
      timeoutMs: 5000,
      killGraceMs: 100,
      onProgress: (update) => updates.push(update),
    });
    expect(outcome).toEqual({ isSuccess: false, message: "fetch-track failed: fixture failure" });
    expect(updates).toEqual([{ percent: 30, message: "starting" }]);
  });

  test("rejects a successful exit without valid JSON", async () => {
    const directory = await createTestDirectory("run-invalid");
    const outputDirectory = join(directory, "music");
    await mkdir(outputDirectory, { recursive: true });
    const fetchTrackBin = await writeExecutable(join(directory, "fetch-track"), fixture_invalidJsonScript);
    const outcome = await runFetchTrackJob({
      fetchTrackBin,
      outputDirectory,
      request: factory_jobRequest("download"),
      jobId: "job-4",
      timeoutMs: 5000,
      killGraceMs: 100,
      onProgress: () => undefined,
    });
    expect(outcome).toEqual({ isSuccess: false, message: "fetch-track returned invalid JSON" });
  });

  test("kills a timed-out worker after the grace period", async () => {
    const directory = await createTestDirectory("run-timeout");
    const outputDirectory = join(directory, "music");
    await mkdir(outputDirectory, { recursive: true });
    const fetchTrackBin = await writeExecutable(join(directory, "fetch-track"), fixture_hangingScript);
    const startedAt = Date.now();
    const outcome = await runFetchTrackJob({
      fetchTrackBin,
      outputDirectory,
      request: factory_jobRequest("download"),
      jobId: "job-5",
      timeoutMs: 50,
      killGraceMs: 50,
      onProgress: () => undefined,
    });
    expect(outcome).toEqual({ isSuccess: false, message: "fetch-track timed out after 50ms" });
    expect(Date.now() - startedAt).toBeLessThan(2000);
  });
});
