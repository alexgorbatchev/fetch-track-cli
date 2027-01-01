import type { Server } from "bun";
import { DEFAULT_HOSTNAME, MAX_JSON_BODY_BYTES, NO_STORE_CACHE_CONTROL } from "./constants.ts";
import { createAuthenticator } from "./createAuthenticator.ts";
import { createRequestGuard } from "./createRequestGuard.ts";
import { createStaticHandler } from "./createStaticHandler.ts";
import { parseJobRequest } from "./parseJobRequest.ts";
import type { ICreateServerOptions } from "./types.ts";

interface IJsonBodySuccess {
  isValid: true;
  value: unknown;
}

interface IJsonBodyFailure {
  isValid: false;
  response: Response;
}

type JsonBodyResult = IJsonBodySuccess | IJsonBodyFailure;

const TEXT_ENCODER = new TextEncoder();

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", NO_STORE_CACHE_CONTROL);
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  return Response.json(body, { status, headers: responseHeaders });
}

function errorResponse(message: string, status: number): Response {
  return jsonResponse({ error: message }, status);
}

function methodNotAllowed(allowedMethod: string): Response {
  return jsonResponse({ error: "Method not allowed" }, 405, { Allow: allowedMethod });
}

async function readJsonBody(request: Request): Promise<JsonBodyResult> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (!Number.isFinite(contentLength) || contentLength < 0) {
      return { isValid: false, response: errorResponse("Invalid Content-Length", 400) };
    }
    if (contentLength > MAX_JSON_BODY_BYTES) {
      return { isValid: false, response: errorResponse("Request body is too large", 413) };
    }
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { isValid: false, response: errorResponse("Could not read request body", 400) };
  }
  if (TEXT_ENCODER.encode(text).byteLength > MAX_JSON_BODY_BYTES) {
    return { isValid: false, response: errorResponse("Request body is too large", 413) };
  }
  try {
    const value: unknown = JSON.parse(text);
    return { isValid: true, value };
  } catch {
    return { isValid: false, response: errorResponse("Request body must be valid JSON", 400) };
  }
}

function isLoopbackAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  return normalized === "::1" || normalized.startsWith("127.") || normalized.startsWith("::ffff:127.");
}

function isLoopbackRequest(request: Request, server: Server<undefined>): boolean {
  const address = server.requestIP(request);
  return address !== null && isLoopbackAddress(address.address);
}

export function createServer(options: ICreateServerOptions): Server<undefined> {
  const hostname = options.hostname ?? (options.config.password ? DEFAULT_HOSTNAME : "127.0.0.1");
  const port = options.port ?? options.config.port;
  const authenticator = createAuthenticator(options.config.password);
  const guard = createRequestGuard();
  const serveStatic = createStaticHandler(options.distDirectory);
  const onError =
    options.onError ??
    ((message: string, error: unknown): void => {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`${message}: ${detail}`);
    });

  return Bun.serve({
    hostname,
    port,
    maxRequestBodySize: MAX_JSON_BODY_BYTES,
    async fetch(request: Request, server: Server<undefined>): Promise<Response> {
      try {
        const pathname = new URL(request.url).pathname;
        if (pathname === "/healthz") {
          if (!isLoopbackRequest(request, server)) {
            const rejection = authenticator.rejectUnauthorized(request);
            if (rejection !== null) return rejection;
          }
          if (request.method !== "GET") return methodNotAllowed("GET");
          return jsonResponse({ status: "ok" });
        }
        const rejection = authenticator.rejectUnauthorized(request);
        if (rejection !== null) return rejection;
        if (pathname === "/api/config") {
          if (request.method !== "GET") return methodNotAllowed("GET");
          return jsonResponse({ outputDirectory: options.config.outputDirectory });
        }
        if (pathname === "/api/jobs") {
          if (request.method !== "POST") return methodNotAllowed("POST");
          const guardRejection = guard.rejectMutation(request);
          if (guardRejection !== null) return guardRejection;
          const bodyResult = await readJsonBody(request);
          if (!bodyResult.isValid) return bodyResult.response;
          const parsed = parseJobRequest(bodyResult.value);
          if (!parsed.isValid) return errorResponse(parsed.message, 400);
          const enqueued = options.jobs.enqueue(parsed.request);
          if (!enqueued.isAccepted) return errorResponse(enqueued.message, 429);
          return jsonResponse({ id: enqueued.id }, 202);
        }
        if (pathname.startsWith("/api/jobs/")) {
          if (request.method !== "GET") return methodNotAllowed("GET");
          const id = pathname.slice("/api/jobs/".length);
          if (id.length === 0 || id.includes("/")) return errorResponse("Job not found", 404);
          const job = options.jobs.getJob(id);
          if (job === null) return errorResponse("Job not found", 404);
          return jsonResponse(job);
        }
        if (pathname.startsWith("/api/")) return errorResponse("Not found", 404);
        if (request.method !== "GET") return methodNotAllowed("GET");
        const staticResponse = await serveStatic(request);
        if (staticResponse !== null) return staticResponse;
        return errorResponse("Not found", 404);
      } catch (error) {
        onError(`Request failed: ${request.method} ${request.url}`, error);
        return errorResponse("Internal server error", 500);
      }
    },
  });
}
