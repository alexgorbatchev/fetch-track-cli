import { describe, expect, test } from "bun:test";
import { createAuthenticator } from "../createAuthenticator.ts";
import { basicAuthHeader, requestWithAuthorization } from "./helpers.ts";

const url = "http://localhost/api/config";

describe("createAuthenticator", () => {
  test("lets every request through when no password is configured", () => {
    expect(createAuthenticator(undefined).rejectUnauthorized(requestWithAuthorization(url))).toBeNull();
    expect(createAuthenticator("").rejectUnauthorized(requestWithAuthorization(url))).toBeNull();
  });

  test("accepts the admin username and configured password", () => {
    const authenticator = createAuthenticator("correct horse: battery");
    const request = requestWithAuthorization(url, basicAuthHeader("admin", "correct horse: battery"));
    expect(authenticator.rejectUnauthorized(request)).toBeNull();
  });

  test("challenges missing, malformed and wrong credentials", async () => {
    const authenticator = createAuthenticator("secret");
    const missing = authenticator.rejectUnauthorized(requestWithAuthorization(url));
    expect(missing?.status).toBe(401);
    expect(missing?.headers.get("www-authenticate")).toBe('Basic realm="fetch-track", charset="UTF-8"');
    expect(await missing?.json()).toEqual({ error: "Authentication required" });

    const malformed = authenticator.rejectUnauthorized(requestWithAuthorization(url, "Bearer secret"));
    expect(malformed?.status).toBe(401);

    const wrongUser = authenticator.rejectUnauthorized(
      requestWithAuthorization(url, basicAuthHeader("operator", "secret")),
    );
    expect(wrongUser?.status).toBe(401);

    const wrongPassword = authenticator.rejectUnauthorized(
      requestWithAuthorization(url, basicAuthHeader("admin", "wrong")),
    );
    expect(wrongPassword?.status).toBe(401);
  });
});
