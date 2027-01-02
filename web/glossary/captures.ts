import type { IGlossaryConfig } from "./types";

const config: IGlossaryConfig = {
  url: process.env.GLOSSARY_URL ?? "http://127.0.0.1:3000",
  root: new URL("..", import.meta.url),
  scale: 1,
  viewport: { width: 1280, height: 840 },
  context: { colorScheme: "dark" },
  shared: ["src/styles.css", "src/components/FetchTrack.tsx"],
  async setup(page) {
    await page.route?.("**/api/config", async (route) => {
      if (route && typeof route === "object" && "fulfill" in route && typeof route.fulfill === "function") {
        await route.fulfill({ json: { outputDirectory: "/music" } });
      }
    });
  },
  screens: {
    "Download workspace": {
      path: "/",
      parts: ["P01", "P02", "P03", "P04"],
      async prepare(page) {
        const query = page.locator("#query");
        if ("fill" in query && typeof query.fill === "function") await query.fill("Example Artist – Example Track");
        await page.evaluate(() => document.getElementById("query")?.blur());
      },
    },
  },
  captures: {
    P01: { source: "src/components/FetchTrack.tsx", target: "form > div:first-child", spotlight: true },
    P02: { source: "src/components/FetchTrack.tsx#function TrackOptions", target: "[aria-labelledby=options-heading]" },
    P03: { source: "src/components/FetchTrack.tsx", target: "[aria-labelledby=destination-heading]", spotlight: true },
    P04: {
      source: "src/components/FetchTrack.tsx#function TrackActivity",
      target: "[aria-labelledby=activity-heading]",
    },
  },
};

export default config;
