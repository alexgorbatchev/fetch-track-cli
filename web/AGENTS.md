# Fetch Track web

Run `bun run check` from `web/` for policy lint, format, type checking, unused code, tests, and the offline glossary check.

Codes such as `P03` refer to entries in `glossary/entries.ts`. With the local web server running, run `bun run screenshots CODE...` for affected entries, or omit the codes after shared layout changes. Inspect the screenshots and update entries, captures, and media in the same commit. Add a new code for each new entry. For a removed entry, delete its capture and media and move its code to `retired`. Never reuse codes.
