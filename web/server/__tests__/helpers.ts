import { onTestFinished } from "bun:test";
import type { Server } from "bun";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJobManager } from "../createJobManager.ts";
import { createServer } from "../createServer.ts";
import type { IJobManager, IJobState, IWebConfig } from "../types.ts";

export type ThrowingAction = () => void;

export type CliFixtureScript = string;

export type CliFixtureJson = string;

export interface ITestHarnessOptions {
  script: string;
  password?: string;
  jobTimeoutMs?: number;
  killGraceMs?: number;
  distDirectory?: string;
  hostname?: string;
  port?: number;
}

export interface ITestHarness {
  directory: string;
  outputDirectory: string;
  fetchTrackBin: string;
  jobs: IJobManager;
  server: Server<undefined>;
  baseUrl: string;
}

export async function createTestDirectory(name: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), `fetch-track-web-${name}-`));
  try {
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
  return directory;
}

export async function writeExecutable(path: string, content: string): Promise<string> {
  await Bun.write(path, content);
  await chmod(path, 0o755);
  return path;
}

export async function createTestHarness(options: ITestHarnessOptions): Promise<ITestHarness> {
  const directory = await createTestDirectory("harness");
  const outputDirectory = join(directory, "music");
  await mkdir(outputDirectory, { recursive: true });
  const fetchTrackBin = await writeExecutable(join(directory, "fetch-track-fixture"), options.script);
  const config: IWebConfig = {
    outputDirectory,
    fetchTrackBin,
    port: 0,
    password: options.password,
  };
  const jobs = createJobManager({
    outputDirectory,
    fetchTrackBin,
    jobTimeoutMs: options.jobTimeoutMs,
    killGraceMs: options.killGraceMs,
  });
  const server = createServer({
    config,
    jobs,
    distDirectory: options.distDirectory ?? join(directory, "dist"),
    hostname: options.hostname ?? "127.0.0.1",
    port: options.port ?? 0,
    onError: () => undefined,
  });
  onTestFinished(async () => {
    server.stop(true);
    await jobs.shutdown();
  });
  return { directory, outputDirectory, fetchTrackBin, jobs, server, baseUrl: server.url.origin };
}

export function postJob(baseUrl: string, body: unknown, headers: HeadersInit = {}): Promise<Response> {
  const requestHeaders = new Headers(headers);
  if (!requestHeaders.has("content-type")) requestHeaders.set("content-type", "application/json");
  if (!requestHeaders.has("origin")) requestHeaders.set("origin", baseUrl);
  return fetch(new URL("/api/jobs", baseUrl), {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isJobState(value: unknown): value is IJobState {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.query === "string" &&
    (value.action === "download" || value.action === "candidates") &&
    (value.status === "queued" ||
      value.status === "running" ||
      value.status === "completed" ||
      value.status === "failed") &&
    typeof value.percent === "number" &&
    typeof value.message === "string"
  );
}

export async function getJob(baseUrl: string, id: string, headers: HeadersInit = {}): Promise<IJobState> {
  const response = await fetch(new URL(`/api/jobs/${id}`, baseUrl), { headers });
  const body: unknown = await response.json();
  if (!isJobState(body)) throw new Error("Unexpected job response");
  return body;
}

export async function readAcceptedJobId(response: Response): Promise<string> {
  const body: unknown = await response.json();
  if (!isRecord(body) || typeof body.id !== "string") throw new Error("Unexpected job creation response");
  return body.id;
}

export async function waitForJobTerminal(
  baseUrl: string,
  id: string,
  headers: HeadersInit = {},
  timeoutMs = 5000,
): Promise<IJobState> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await getJob(baseUrl, id, headers);
    if (job.status === "completed" || job.status === "failed") return job;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for job ${id}`);
}

export function basicAuthHeader(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
}

export function captureThrownMessage(action: ThrowingAction): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

export function requestWithAuthorization(url: string, authorization?: string): Request {
  const headers = new Headers();
  if (authorization !== undefined) headers.set("authorization", authorization);
  return new Request(url, { headers });
}
