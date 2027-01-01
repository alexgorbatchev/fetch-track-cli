import { realpath, stat } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { NO_STORE_CACHE_CONTROL, STATIC_CACHE_CONTROL } from "./constants.ts";
import type { StaticFileHandler } from "./types.ts";

function badRequest(message: string): Response {
  return Response.json({ error: message }, { status: 400, headers: { "Cache-Control": NO_STORE_CACHE_CONTROL } });
}

function isWithinDirectory(directory: string, target: string): boolean {
  return target === directory || target.startsWith(`${directory}${sep}`);
}

export function createStaticHandler(distDirectory: string): StaticFileHandler {
  const resolvedDistDirectory = resolve(distDirectory);
  return async (request: Request): Promise<Response | null> => {
    if (request.method !== "GET") return null;
    const pathname = new URL(request.url).pathname;
    let decodedPath: string;
    try {
      decodedPath = decodeURIComponent(pathname);
    } catch {
      return badRequest("Invalid path");
    }
    if (decodedPath.includes("\0") || decodedPath.includes("\\")) {
      return badRequest("Invalid path");
    }
    const candidatePath =
      decodedPath === "/"
        ? resolve(resolvedDistDirectory, "index.html")
        : resolve(resolvedDistDirectory, `.${decodedPath}`);
    if (!isWithinDirectory(resolvedDistDirectory, candidatePath)) return null;
    let realDistDirectory: string;
    let realTargetPath: string;
    try {
      realDistDirectory = await realpath(resolvedDistDirectory);
      realTargetPath = await realpath(candidatePath);
    } catch {
      return null;
    }
    if (!isWithinDirectory(realDistDirectory, realTargetPath)) return null;
    let targetStat: Awaited<ReturnType<typeof stat>>;
    try {
      targetStat = await stat(realTargetPath);
    } catch {
      return null;
    }
    if (!targetStat.isFile()) return null;
    const file = Bun.file(realTargetPath);
    const cacheControl =
      relative(resolvedDistDirectory, candidatePath) === "index.html" ? NO_STORE_CACHE_CONTROL : STATIC_CACHE_CONTROL;
    return new Response(file, {
      headers: {
        "Content-Type": file.type || "application/octet-stream",
        "Cache-Control": cacheControl,
        "X-Content-Type-Options": "nosniff",
      },
    });
  };
}
