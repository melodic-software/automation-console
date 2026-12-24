# Architecture

`automation-console` is structured as a zero-dependency, erasable Node 24 TypeScript codebase using strict vertical-slice isolation enforced by [`test/architecture.test.ts`](../test/architecture.test.ts).

## Slice Topology

- **`src/shared/` (pure, zero-I/O):** Shared domain types, secret scrubbing, runtime guards (`guards.ts`), version SSOT (`version.ts`), OTLP/telemetry reconciliation, perf-budget deduplication, dynamic workflow taxonomy resolution, and vendored contract helpers. Never imports `node:*` builtins or `src/slices/*`.
- **Pure slices (zero-I/O):** `watch-pr`, `status`, `bottlenecks`, `dashboard`, and `trace`. Must never call `fetch()` or import Node builtins or I/O slices.
- **I/O slices:**
  - `daemon`: GitHub REST/GraphQL ETag client, token resolution, org/repo discovery, `automation.json` convention fetching, paginated artifact download and disk cache, and bounded collection cycles.
  - `web-ui`: Loopback-only HTTP server (`127.0.0.1` / `::1`), strict CSP (`media-src 'self'`, `Cache-Control: no-cache` on HTML views) and Host/Origin/CSRF guards, allowlisted static asset router (`/styles.css`, `/app.js`, `/app/*.js`), revision-keyed render cache, SSE hub (`/api/events`), run artifact & `Range`-capable media proxy, persistent terminal workspace, and audited HIL routes.
  - `worktree-audit`: Read-only local git worktree status and staleness scanner.

Import and size limits are listed under [Architectural & Runtime Invariants](../FEATURES.md#architectural--runtime-invariants).

## Dynamic Decoupling

Repository stage routing, workflow classification, and review gates are derived dynamically at runtime rather than hardcoded to any single organization:

1. Per-repo `automation.json` policies supply stage order, review stages, admission limits, and default harness metadata.
2. Dynamic taxonomy resolution classifies automation, eval, and maintenance workflows from repo metadata and bounded token rules.
3. Merge-queue gate workflows and default branch names come from repository metadata with deterministic fallbacks.
4. `test/architecture.test.ts` blocks hardcoded org/repo names and bare GitHub numeric IDs in `src/`.

## Caching, Quotas, and Rendering

- **ETag cache, artifact cache, and budget reserve:** See [Collection controls](../FEATURES.md#collection-controls) and [Telemetry Collection & Spend/Waste Coverage](../FEATURES.md#telemetry-collection--spendwaste-coverage).
- **Runner-billing disk cache (`runner-billing-cache.json`):** Bounded 2048-entry atomic JSON cache persisted beside `artifact-cache.jsonl` so completed `/actions/runs/{id}/timing` lookups survive restarts without cold refetching.
- **Revision-keyed render cache:** `MonitorDaemonState.revision` increments on cycle completion, error recording, and settings changes so `web-ui` serves cached scrubbed snapshots, view models, HTML, and JSON in O(1) without serializing collector metadata on every request.
