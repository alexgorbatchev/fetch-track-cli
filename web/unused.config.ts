import { defineConfig } from "ts-unused";

export default defineConfig({
  // The glossary's separate page bundle consumes these exports.
  ignoreFilePatterns: ["glossary/entries.ts"],
});
