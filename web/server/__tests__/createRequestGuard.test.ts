import { describe, expect, test } from "bun:test";
import { createRequestGuard } from "../createRequestGuard.ts";

function mutationRequest(headers: HeadersInit): Request {
  return new Request("http://localhost:3000/api/jobs", {
    method: "POST",
    headers,
    body: "{}",
  });
}

describe("createRequestGuard", () => {
  test("accepts same-origin JSON mutations and non-browser JSON clients", () => {
    const guard = createRequestGuard();
    expect(
      guard.rejectMutation(
        mutationRequest({
          host: "music.example",
          origin: "https://music.example",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json; charset=utf-8",
        }),
      ),
    ).toBeNull();
    expect(
      guard.rejectMutation(
        mutationRequest({
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "content-type": "application/json",
        }),
      ),
    ).toBeNull();
    expect(guard.rejectMutation(mutationRequest({ "content-type": "application/json" }))).toBeNull();
  });

  test("rejects non-JSON bodies", async () => {
    const guard = createRequestGuard();
    const form = guard.rejectMutation(mutationRequest({ "content-type": "application/x-www-form-urlencoded" }));
    expect(form?.status).toBe(415);
    expect(await form?.json()).toEqual({ error: "Request body must be application/json" });

    const missing = guard.rejectMutation(mutationRequest({}));
    expect(missing?.status).toBe(415);
  });

  test("rejects foreign, malformed and browser cross-site mutations", async () => {
    const guard = createRequestGuard();
    const foreignOrigin = guard.rejectMutation(
      mutationRequest({ host: "music.example", origin: "https://evil.example", "content-type": "application/json" }),
    );
    expect(foreignOrigin?.status).toBe(403);
    expect(await foreignOrigin?.json()).toEqual({ error: "Request origin is not this server" });

    const malformedOrigin = guard.rejectMutation(
      mutationRequest({ host: "music.example", origin: "null", "content-type": "application/json" }),
    );
    expect(malformedOrigin?.status).toBe(403);

    const missingHost = guard.rejectMutation(
      mutationRequest({ origin: "https://music.example", "content-type": "application/json" }),
    );
    expect(missingHost?.status).toBe(403);

    const crossSite = guard.rejectMutation(
      mutationRequest({
        host: "music.example",
        origin: "https://music.example",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      }),
    );
    expect(crossSite?.status).toBe(403);
    expect(await crossSite?.json()).toEqual({ error: "Request is not same-origin" });
  });
});
