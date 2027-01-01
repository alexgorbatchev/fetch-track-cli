import type { IRequestGuard } from "./types.ts";

function forbidden(message: string): Response {
  return Response.json({ error: message }, { status: 403, headers: { "Cache-Control": "no-store" } });
}

export function createRequestGuard(): IRequestGuard {
  return {
    rejectMutation(request: Request): Response | null {
      const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
      if (contentType !== "application/json") {
        return Response.json(
          { error: "Request body must be application/json" },
          { status: 415, headers: { "Cache-Control": "no-store" } },
        );
      }
      const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
      if (fetchSite !== undefined && fetchSite !== "same-origin") {
        return forbidden("Request is not same-origin");
      }
      const origin = request.headers.get("origin");
      if (origin !== null) {
        const requestHost = request.headers.get("host")?.trim().toLowerCase();
        if (requestHost === undefined || requestHost.length === 0) {
          return forbidden("Request host is missing");
        }
        let originHost: string;
        try {
          const originUrl = new URL(origin);
          if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") {
            return forbidden("Request origin is not this server");
          }
          originHost = originUrl.host.toLowerCase();
        } catch {
          return forbidden("Request origin is not this server");
        }
        if (originHost !== requestHost) return forbidden("Request origin is not this server");
      }
      return null;
    },
  };
}
