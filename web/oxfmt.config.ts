import createOxfmtConfig from "@alexgorbatchev/typescript-ai-policy/oxfmt-config";
import glossaryTool from "./glossary/tool.json";

export default createOxfmtConfig(() => ({
  ignorePatterns: [
    "dist/**",
    "glossary/changes/**",
    "glossary/seen.json",
    "glossary/screens.ts",
    "glossary/site/glossary.js",
    "glossary/site/theme.js",
    ...Object.keys(glossaryTool).map((file) => `glossary/${file}`),
  ],
}));
