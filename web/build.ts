import tailwindPlugin from "bun-plugin-tailwind";
import { cp } from "node:fs/promises";

await Bun.build({
  entrypoints: ["./src/index.html"],
  outdir: "./dist",
  minify: true,
  target: "browser",
  plugins: [tailwindPlugin],
});
await cp("./glossary/site", "./dist/glossary", { recursive: true });
