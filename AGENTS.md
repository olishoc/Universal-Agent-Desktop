# Instructions for coding agents

- Run `npm run check:ci` before finishing. Use `npm run format` to fix formatting.
- Functions are limited to 300 lines and 150 statements. If a function is over a limit, split it along real responsibilities into well-named functions, not arbitrary pieces.
- Never raise the limits or add a new `biome-ignore` to get past them.
- Avoid adding code to functions marked `grandfathered`: put new logic in a separate function and call it.
