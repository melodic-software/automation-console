# AGENTS.md

## Hard invariants

- `package.json` keeps `dependencies` empty, and the code runs on Node.js `>=24` without `node_modules` ([ADR 0001](docs/adr/0001-no-runtime-dependencies.md)).
- `bin/automation-console.mjs` stays a minimal ESM shim into the `.ts` sources.
- `npm run test:arch` enforces the import rules between slices, the slices without I/O, and fewer than 400 lines per `src/` module.
- API payloads and UI panels never show `NaN` or `undefined`.
- Every JSON route scrubs tokens and secrets before output.

## Vendored contracts

Do not edit these here. `ci-workflows` owns `schemas/v1/*.schema.json` (except `ratchet-overrides.schema.json`) and `schemas/automation-config-resolver/`. `standards` owns `schemas/github-actions-conventions/vocabulary.json` and `schemas/v1/ratchet-overrides.schema.json`, delivered by `standards-sync`. To refresh the `ci-workflows` files from a checkout of its `main`:

```bash
node /path/to/ci-workflows/packages/automation-core/scripts/build-consumer-bundle.mjs \
  --sync --source /path/to/ci-workflows \
  --resolver-dir schemas/automation-config-resolver \
  --schemas-dir schemas/v1 --layout shared --manifest \
  --slice retry-policy --slice pr-snapshot --slice telemetry-primitives
```
