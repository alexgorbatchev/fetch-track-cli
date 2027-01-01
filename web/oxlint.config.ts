import createOxlintConfig from "@alexgorbatchev/typescript-ai-policy/oxlint-config";
import glossaryTool from "./glossary/tool.json";

export default createOxlintConfig({
  ignorePatterns: [
    "dist/**",
    "glossary/changes/**",
    "glossary/site/**",
    ...Object.keys(glossaryTool).map((file) => `glossary/${file}`),
  ],
});
