import type { Server } from "bun";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { createJobManager } from "./createJobManager.ts";
import { createServer } from "./createServer.ts";
import { parseConfig } from "./parseConfig.ts";
import type { IWebConfig } from "./types.ts";

function printStartupError(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`ERR: ${message}`);
}

async function verifyOutputDirectory(outputDirectory: string): Promise<void> {
  let directoryStat: Awaited<ReturnType<typeof stat>>;
  try {
    directoryStat = await stat(outputDirectory);
  } catch {
    throw new Error(`FETCH_TRACK_OUTPUT_DIR is not accessible: ${outputDirectory}`);
  }
  if (!directoryStat.isDirectory()) {
    throw new Error(`FETCH_TRACK_OUTPUT_DIR is not a directory: ${outputDirectory}`);
  }
}

async function main(): Promise<void> {
  let config: IWebConfig;
  try {
    config = parseConfig(process.env);
  } catch (error) {
    printStartupError(error);
    process.exitCode = 1;
    return;
  }
  try {
    await verifyOutputDirectory(config.outputDirectory);
  } catch (error) {
    printStartupError(error);
    process.exitCode = 1;
    return;
  }
  const jobs = createJobManager({
    outputDirectory: config.outputDirectory,
    fetchTrackBin: config.fetchTrackBin,
  });
  const distDirectory = resolve(import.meta.dir, "..", "dist");
  let server: Server<undefined>;
  try {
    server = createServer({ config, jobs, distDirectory });
  } catch (error) {
    printStartupError(error);
    await jobs.shutdown();
    process.exitCode = 1;
    return;
  }
  console.log(`fetch-track web listening on port ${server.port ?? config.port}`);
  let isStopping = false;
  const stop = async (): Promise<void> => {
    if (isStopping) return;
    isStopping = true;
    server.stop(true);
    await jobs.shutdown();
  };
  process.on("SIGINT", () => {
    void stop();
  });
  process.on("SIGTERM", () => {
    void stop();
  });
}

await main();
