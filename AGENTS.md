# AGENTS.md

## Hard invariants

- `package.json` keeps `dependencies` empty, and the code runs on Node.js `>=24` without `node_modules` ([ADR 0001](docs/adr/0001-no-runtime-dependencies.md)).
- `bin/automation-console.mjs` stays a minimal ESM shim into the `.ts` sources.
- `npm run test:arch` enforces the import rules between slices, the slices without I/O, and fewer than 400 lines per `src/` module.
- API payloads and UI panels never show `NaN` or `undefined`.
- Every JSON route scrubs tokens and secrets before output.

## Shared files

[`shared-files.json`](shared-files.json) pins the settings parser and schemas from `ci-workflows`, and the workflow vocabulary and the ratchet schema from `standards`. Don't edit fetched files here. After changing a pin, run `node shared-files.mjs` from the repository root.
