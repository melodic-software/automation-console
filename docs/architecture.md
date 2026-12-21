# Architecture

`automation-console` is structured as a zero-dependency, erasable Node 24 TypeScript codebase using strict vertical-slice isolation enforced by [`test/architecture.test.ts`](../test/architecture.test.ts).

## Slice Topology

- **`src/shared/` (pure, zero-I/O):** Shared domain types, secret scrubbing, runtime guards (`guards.ts`), version SSOT (`version.ts`), OTLP/telemetry reconciliation, perf-budget deduplication, dynamic workflow taxonomy resolution, and vendored contract helpers. Never imports `node:*` builtins or `src/slices/*`.
- **Pure slices (zero-I/O):** `watch-pr`, `status`, `bottlenecks`, `dashboard`, and `trace`. Must never call `fetch()` or import Node builtins or I/O slices.
- **I/O slices:**
  - `daemon`: GitHub REST/GraphQL ETag client, token resolution, org/repo discovery, `automation.json` convention fetching, paginated artifact download and disk cache, and bounded collection cycles.
  - `web-ui`: Loopback-only HTTP server (`127.0.0.1` / `::1`), strict CSP and Host/Origin/CSRF guards, allowlisted static asset router (`/styles.css`, `/app.js`, `/app/*.js`), revision-keyed render cache, SSE hub (`/api/events`), run artifact inspection, and opt-in HIL routes.
  - `worktree-audit`: Read-only local git worktree status and staleness scanner.

Cross-slice imports may target only `src/shared/*` or `src/slices/<target>/index.ts`. Every non-test module under `src/` stays strictly under 400 lines, and every file in the package stays at or under 1000 lines.

## Dynamic Decoupling

Repository stage routing, workflow classification, and review gates are derived dynamically at runtime rather than hardcoded to any single organization:

1. Per-repo `automation.json` policies supply stage order, review stages, admission limits, and default harness metadata.
2. Dynamic taxonomy resolution classifies automation, eval, and maintenance workflows from repo metadata and bounded token rules.
3. Merge-queue gate workflows and default branch names come from repository metadata with deterministic fallbacks.
4. `test/architecture.test.ts` blocks hardcoded org/repo names and bare GitHub numeric IDs in `src/`.

## Caching, Quotas, and Rendering

- **ETag disk cache (`etag-cache.json`):** Persists conditional-request ETags and bodies atomically so restarts answer from HTTP `304` responses without burning GitHub quota.
- **Artifact disk cache (`artifact-cache.jsonl`):** Bounded per-repo (400 entries) and global (6000 entries) 7-day TTL cache with fair eviction from the largest repository.
- **Runner-billing disk cache (`runner-billing-cache.json`):** Bounded 2048-entry atomic JSON cache persisted beside `artifact-cache.jsonl` so completed `/actions/runs/{id}/timing` lookups survive restarts without cold refetching.
- **Budget reserve:** Refuses requests when remaining REST or GraphQL quota drops below the configured reserve (capped at half the window limit).
- **Revision-keyed render cache:** `MonitorDaemonState.revision` increments on cycle completion, error recording, and settings changes so `web-ui` serves cached scrubbed snapshots, view models, HTML, and JSON in O(1) without serializing collector metadata on every request.
