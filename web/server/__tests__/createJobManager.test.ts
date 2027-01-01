import { describe, expect, test, onTestFinished } from "bun:test";
import assert from "node:assert";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createJobManager } from "../createJobManager.ts";
import { factory_jobRequest, fixture_hangingScript } from "./fixtures";
import { createTestDirectory, writeExecutable } from "./helpers.ts";

describe("createJobManager", () => {
  test("bounds the queue, runs one worker and shuts down cleanly", async () => {
    const directory = await createTestDirectory("manager");
    const outputDirectory = join(directory, "music");
    await mkdir(outputDirectory, { recursive: true });
    const fetchTrackBin = await writeExecutable(join(directory, "fetch-track"), fixture_hangingScript);
    const jobs = createJobManager({
      outputDirectory,
      fetchTrackBin,
      jobTimeoutMs: 5000,
      killGraceMs: 50,
    });
    onTestFinished(() => jobs.shutdown());

    const first = jobs.enqueue(factory_jobRequest("download"));
    assert(first.isAccepted);
    const queuedIds: string[] = [];
    for (let index = 0; index < 10; index += 1) {
      const result = jobs.enqueue(factory_jobRequest("download"));
      assert(result.isAccepted);
      queuedIds.push(result.id);
    }
    expect(jobs.enqueue(factory_jobRequest("download"))).toEqual({
      isAccepted: false,
      message: "Job queue is full; wait for a running job to finish",
    });
    expect(jobs.getJob(first.id)?.status).toBe("running");
    expect(jobs.getJob("missing-job")).toBeNull();

    await jobs.shutdown();
    expect(jobs.getJob(first.id)).toEqual({
      id: first.id,
      query: "Fixture Track",
      action: "download",
      status: "failed",
      percent: 0,
      message: "fetch-track was cancelled",
    });
    const queuedId = queuedIds[0];
    assert(queuedId !== undefined);
    expect(jobs.getJob(queuedId)).toEqual({
      id: queuedId,
      query: "Fixture Track",
      action: "download",
      status: "failed",
      percent: 0,
      message: "Server shutting down",
    });
    expect(jobs.enqueue(factory_jobRequest("download"))).toEqual({
      isAccepted: false,
      message: "Server is shutting down",
    });
  });
});
