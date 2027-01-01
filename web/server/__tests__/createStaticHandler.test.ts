import { describe, expect, test } from "bun:test";
import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { createStaticHandler } from "../createStaticHandler.ts";
import { createTestDirectory } from "./helpers.ts";

describe("createStaticHandler", () => {
  test("serves index.html at the root and built assets beneath dist", async () => {
    const directory = await createTestDirectory("static");
    const distDirectory = join(directory, "dist");
    await mkdir(join(distDirectory, "assets"), { recursive: true });
    await Bun.write(join(distDirectory, "index.html"), "<!doctype html><title>Fixture</title>");
    await Bun.write(join(distDirectory, "assets", "app.js"), "console.log(1);");
    const handler = createStaticHandler(distDirectory);

    const indexResponse = await handler(new Request("http://localhost/"));
    expect(indexResponse?.status).toBe(200);
    expect(indexResponse?.headers.get("content-type")).toBe("text/html;charset=utf-8");
    expect(indexResponse?.headers.get("cache-control")).toBe("no-store");
    expect(await indexResponse?.text()).toBe("<!doctype html><title>Fixture</title>");

    const assetResponse = await handler(new Request("http://localhost/assets/app.js"));
    expect(assetResponse?.status).toBe(200);
    expect(assetResponse?.headers.get("content-type")).toBe("text/javascript;charset=utf-8");
    expect(assetResponse?.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await assetResponse?.text()).toBe("console.log(1);");
  });

  test("does not escape dist through traversal, absolute paths or symlinks", async () => {
    const directory = await createTestDirectory("static-escape");
    const distDirectory = join(directory, "dist");
    await mkdir(distDirectory, { recursive: true });
    await Bun.write(join(distDirectory, "index.html"), "<!doctype html>");
    await Bun.write(join(directory, "secret.txt"), "secret");
    await symlink(join(directory, "secret.txt"), join(distDirectory, "escape.txt"));
    const handler = createStaticHandler(distDirectory);

    expect(await handler(new Request("http://localhost/%2e%2e/secret.txt"))).toBeNull();
    expect(await handler(new Request("http://localhost/%2fetc%2fpasswd"))).toBeNull();
    expect(await handler(new Request("http://localhost/escape.txt"))).toBeNull();
    expect(await handler(new Request("http://localhost/missing.js"))).toBeNull();
  });

  test("rejects invalid paths and ignores non-GET requests", async () => {
    const directory = await createTestDirectory("static-invalid");
    const distDirectory = join(directory, "dist");
    await mkdir(distDirectory, { recursive: true });
    await Bun.write(join(distDirectory, "index.html"), "<!doctype html>");
    const handler = createStaticHandler(distDirectory);

    const invalidEncoding = await handler(new Request("http://localhost/%zz"));
    expect(invalidEncoding?.status).toBe(400);
    expect(await invalidEncoding?.json()).toEqual({ error: "Invalid path" });

    const backslash = await handler(new Request("http://localhost/%5c..%5csecret"));
    expect(backslash?.status).toBe(400);

    expect(await handler(new Request("http://localhost/", { method: "POST", body: "{}" }))).toBeNull();
  });
});
