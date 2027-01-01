import { describe, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  factory_jobRequest,
  fixture_candidatesResultJson,
  fixture_candidatesScript,
  fixture_downloadResultJson,
  fixture_downloadScript,
  fixture_failureScript,
} from "./fixtures";
import { basicAuthHeader, createTestHarness, postJob, readAcceptedJobId, waitForJobTerminal } from "./helpers.ts";

async function createDistIndex(directory: string, contents: string): Promise<void> {
  const distDirectory = join(directory, "dist");
  await mkdir(distDirectory, { recursive: true });
  await Bun.write(join(distDirectory, "index.html"), contents);
}

describe("createServer", () => {
  test("serves configuration and health without CORS headers", async () => {
    const harness = await createTestHarness({ script: fixture_downloadScript });
    await createDistIndex(harness.directory, "<!doctype html><title>Fetch Track Fixture</title>");

    const configResponse = await fetch(new URL("/api/config", harness.baseUrl));
    expect(configResponse.status).toBe(200);
    expect(configResponse.headers.get("access-control-allow-origin")).toBeNull();
    expect(configResponse.headers.get("cache-control")).toBe("no-store");
    expect(await configResponse.json()).toEqual({ outputDirectory: harness.outputDirectory });

    const healthResponse = await fetch(new URL("/healthz", harness.baseUrl));
    expect(healthResponse.status).toBe(200);
    expect(await healthResponse.json()).toEqual({ status: "ok" });

    const indexResponse = await fetch(new URL("/", harness.baseUrl));
    expect(indexResponse.status).toBe(200);
    expect(await indexResponse.text()).toBe("<!doctype html><title>Fetch Track Fixture</title>");

    const missingResponse = await fetch(new URL("/api/unknown", harness.baseUrl));
    expect(missingResponse.status).toBe(404);
    expect(await missingResponse.json()).toEqual({ error: "Not found" });
  });

  test("lists candidates, completes a download and reports the result JSON", async () => {
    const candidatesHarness = await createTestHarness({ script: fixture_candidatesScript });
    const candidatesPost = await postJob(candidatesHarness.baseUrl, factory_jobRequest("candidates"));
    expect(candidatesPost.status).toBe(202);
    const candidatesId = await readAcceptedJobId(candidatesPost);
    const candidatesJob = await waitForJobTerminal(candidatesHarness.baseUrl, candidatesId);
    expect(candidatesJob).toEqual({
      id: candidatesId,
      query: "Fixture Track",
      action: "candidates",
      status: "completed",
      percent: 100,
      message: "Candidates ready",
      result: JSON.parse(fixture_candidatesResultJson),
    });

    const downloadHarness = await createTestHarness({ script: fixture_downloadScript });
    const downloadPost = await postJob(
      downloadHarness.baseUrl,
      factory_jobRequest("download", { skipMetadata: true, noCache: true }),
    );
    expect(downloadPost.status).toBe(202);
    const downloadId = await readAcceptedJobId(downloadPost);
    const downloadJob = await waitForJobTerminal(downloadHarness.baseUrl, downloadId);
    expect(downloadJob).toEqual({
      id: downloadId,
      query: "Fixture Track",
      action: "download",
      status: "completed",
      percent: 100,
      message: "Download complete",
      result: JSON.parse(fixture_downloadResultJson),
    });
  });

  test("marks failed CLI runs as failed with a concise message", async () => {
    const harness = await createTestHarness({ script: fixture_failureScript });
    const post = await postJob(harness.baseUrl, factory_jobRequest("download"));
    expect(post.status).toBe(202);
    const id = await readAcceptedJobId(post);
    const job = await waitForJobTerminal(harness.baseUrl, id);
    expect(job).toEqual({
      id,
      query: "Fixture Track",
      action: "download",
      status: "failed",
      percent: 30,
      message: "fetch-track failed: fixture failure",
    });
    expect("result" in job).toBe(false);
  });

  test("validates requests and rejects cross-site mutations", async () => {
    const harness = await createTestHarness({ script: fixture_downloadScript });
    const invalid = await postJob(harness.baseUrl, {});
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "query: Invalid input: expected string, received undefined" });

    const foreignOrigin = await postJob(harness.baseUrl, factory_jobRequest(), { origin: "https://evil.example" });
    expect(foreignOrigin.status).toBe(403);
    expect(await foreignOrigin.json()).toEqual({ error: "Request origin is not this server" });
    expect(foreignOrigin.headers.get("access-control-allow-origin")).toBeNull();

    const wrongContentType = await postJob(harness.baseUrl, factory_jobRequest(), { "content-type": "text/plain" });
    expect(wrongContentType.status).toBe(415);
    expect(await wrongContentType.json()).toEqual({ error: "Request body must be application/json" });

    const malformedJson = await fetch(new URL("/api/jobs", harness.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json", origin: harness.baseUrl },
      body: "{",
    });
    expect(malformedJson.status).toBe(400);
    expect(await malformedJson.json()).toEqual({ error: "Request body must be valid JSON" });

    const unknownJob = await fetch(new URL("/api/jobs/missing", harness.baseUrl));
    expect(unknownJob.status).toBe(404);
    expect(await unknownJob.json()).toEqual({ error: "Job not found" });

    const wrongMethod = await fetch(new URL("/api/jobs", harness.baseUrl));
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");
  });

  test("requires basic authentication on every public route when configured", async () => {
    const harness = await createTestHarness({ script: fixture_candidatesScript, password: "s3cret:value" });
    await createDistIndex(harness.directory, "<!doctype html><title>Protected</title>");
    const authorization = basicAuthHeader("admin", "s3cret:value");

    const unauthorizedConfig = await fetch(new URL("/api/config", harness.baseUrl));
    expect(unauthorizedConfig.status).toBe(401);
    expect(unauthorizedConfig.headers.get("www-authenticate")).toBe('Basic realm="fetch-track", charset="UTF-8"');
    expect(await unauthorizedConfig.json()).toEqual({ error: "Authentication required" });

    const unauthorizedIndex = await fetch(new URL("/", harness.baseUrl));
    expect(unauthorizedIndex.status).toBe(401);

    const authorizedConfig = await fetch(new URL("/api/config", harness.baseUrl), {
      headers: { authorization },
    });
    expect(authorizedConfig.status).toBe(200);
    expect(await authorizedConfig.json()).toEqual({ outputDirectory: harness.outputDirectory });

    const authorizedIndex = await fetch(new URL("/", harness.baseUrl), { headers: { authorization } });
    expect(authorizedIndex.status).toBe(200);
    expect(await authorizedIndex.text()).toBe("<!doctype html><title>Protected</title>");

    const unauthorizedPost = await postJob(harness.baseUrl, factory_jobRequest("candidates"));
    expect(unauthorizedPost.status).toBe(401);

    const authorizedPost = await postJob(harness.baseUrl, factory_jobRequest("candidates"), { authorization });
    expect(authorizedPost.status).toBe(202);
    const id = await readAcceptedJobId(authorizedPost);
    const completed = await waitForJobTerminal(harness.baseUrl, id, { authorization });
    expect(completed.status).toBe("completed");

    const localHealth = await fetch(new URL("/healthz", harness.baseUrl));
    expect(localHealth.status).toBe(200);
  });
});
