# automation-console

Local-first automation console CLI and loopback Web UI (`@melodic-software/automation-console`).

- Configuration and stage routing: [`automation.json`](automation.json).
- Feature map and runtime invariants: [`FEATURES.md`](FEATURES.md).
- Org-wide review criteria: [`REVIEW.md`](https://github.com/melodic-software/standards/blob/main/REVIEW.md).

## Worktree and Editing Rules

- Never edit directly on `main` in a shared checkout; create a dedicated worktree branched from `origin/main` first.
- Keep `bin/automation-console.mjs` and `src/` 100% zero-dependency, erasable Node 24 TypeScript (`dependencies: {}`).
- Preserve vertical-slice isolation (`shared/` and pure slices stay zero-I/O; `src/` modules stay `< 400` LOC; `test/architecture.test.ts`).

## Local Verification

```bash
node bin/automation-console.mjs --help
npm test
npm ci --ignore-scripts
npm run typecheck
npm run lint
```
