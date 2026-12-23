# automation-console Feature Map & Invariants

Living contract for `@melodic-software/automation-console` HTTP endpoints, UI sections, KPI definitions, and verification invariants.

## HTTP Endpoints

All routes are served exclusively over loopback (`127.0.0.1` or `::1`) with `Cache-Control: no-store`, strict CSP (`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and Host-header DNS rebinding validation (`421` on mismatch). Routes accept `GET` / `HEAD` only (other methods return `405`), except `POST /settings` (see [Collection controls](#collection-controls)) and opt-in allowlisted `POST /api/hil/dispatch` / `POST /api/hil/signal` on a live server.

| Route | Content-Type | Purpose |
| --- | --- | --- |
| `/` | `text/html; charset=utf-8` | Primary live monitor Web UI across 7 workspace hubs (Overview, PRs & Checks, Repos & Config, Delivery & Trends, Spend & Waste, Live & HIL, Diagnostics) |
| `/index.html` | `text/html; charset=utf-8` | Alias for `/` |
| `/trends.html` | `text/html; charset=utf-8` | Canonical trends alias rendering the live dashboard |
| `/report` | `text/html; charset=utf-8` | Full static-style report view with all sections rendered inline |
| `/styles.css`, `/report.css` | `text/css; charset=utf-8` | External stylesheets for the live loopback UI and `/report` |
| `/favicon.svg`, `/noise.svg` | `image/svg+xml` | Static vector assets served over loopback (`/favicon.ico` returns `204 No Content`) |
| `/app.js`, `/app/*.js` | `application/javascript; charset=utf-8` | Allowlisted native browser ESM client modules driving live SSE updates, drawer inspection, and HIL controls |
| `/api/fragment` | `application/json; charset=utf-8` | JSON partial update envelope (`{ schemaVersion: 1, html, title, hub, repo, hubLabel }`) for SPA View Transitions |
| `/api/events` | `text/event-stream; charset=utf-8` | SSE stream of live lifecycle transitions, tailing, and replay (`Last-Event-ID`) |
| `/api/session` | `application/json; charset=utf-8` | CSRF token, HIL capability flags, allowed repositories/workflows, and `commandIndex.prs` |
| `/api/runs`, `/api/runs/:id/{transcript,result}` | `application/json; charset=utf-8` | Secret-scrubbed run summaries (`schemaVersion: 1`, `totalCount`, `truncated`, `runs`), bounded transcripts, and run results (local artifacts, on-demand GitHub Actions jobs/steps via `?repo=` with explicit `remoteFetchSkipped` + hint when called without `X-Console-Token`, snapshot telemetry, or lifecycle fallback) |
| `POST /api/hil/{dispatch,signal}` | `application/json; charset=utf-8` | Allowlisted workflow dispatch and issue/PR label/field signals (`X-Console-Token`) |
| `/api/state` | `application/json; charset=utf-8` | Full `DashboardViewModel` (`schemaVersion: 1`, `collection` live state or `null` offline, `stages`, `dodScorecard`, `kpiCards`, `validationChecks`, `repoConventions` with `outerLoop`, `outerLoopAdoption`, `spendBreakdown`, `wasteSummary`, `snapshot` including `mainRedDurationMs`, `mainRedByRepo`, and `bottlenecks.kpiRollup` with `devexLatency`, `reviewRounds`, expanded `postMergeRevert`, `evalBaselines`, `totalCacheCreationTokens`, `spendByCategory`, `spendByLane`, `spendByCredential`, `spendByModel`, `runnerBilling`, and `wasteSummary`) |
| `/api/bottlenecks` | `application/json; charset=utf-8` | `BottlenecksReport` (`schemaVersion: 1`, `kpiRollup` including `devexLatency`, `reviewRounds`, expanded `postMergeRevert`, and `evalBaselines`, `bottlenecks`, `mainRedDurationMs`, `mainRedByRepo`, `runnerQueueWait`, `spendBreakdown`, `wasteSummary`) |
| `/api/status` | `application/json; charset=utf-8` | `FleetStatusReport` (`schemaVersion: 1`) with per-repository coverage, PRs and limits |
| `/api/traces` | `application/json; charset=utf-8` | `TraceQueryReport` (`schemaVersion: 1`) correlated OTLP spans and lane outcomes |
| `/api/worktrees` | `application/json; charset=utf-8` | `WorktreeAuditReport` (`schemaVersion: 1`, `available: boolean`, `readOnly: true`, `entries`) read-only local git worktree audit |
| `/healthz`, `/api/health` | `application/json; charset=utf-8` | Liveness, initialization state (`initializing`, `cycleCount`), `collection` state, rate-limit budget, and collector metadata |
| `POST /settings` | `303` redirect or `200` JSON | Live servers only: trigger manual refresh (`action=refresh`), switch collection on or off, set the poll interval, or reset to configured defaults (requires same-origin headers and `_csrf` form field or `X-Console-Token`; returns `200` JSON when `Accept: application/json`) |

## Collection controls

A live server collects on a timer that can be switched off or slowed down without a restart.

- **Configured defaults**: `--interval` / `--interval-ms`, then `AUTOMATION_CONSOLE_INTERVAL` (seconds), then the `--config` file's `pollIntervalMs`, then 60 s. `AUTOMATION_CONSOLE_ENABLED` (`on` / `off`) or the config file's `enabled` sets whether collection starts on. `--budget-reserve`, `AUTOMATION_CONSOLE_BUDGET_RESERVE`, or the config file's `budgetReserve` sets the reserve (default 2000).
- **App changes**: The overview's controls post to `/settings`: turn collection off or on, choose an interval from 30 s to 1 h, or **Use configured defaults**. Changes take effect at once and persist in `settings.json` beside the artifact cache, overriding configured defaults across restarts until reset. `POST /settings` accepts only `application/x-www-form-urlencoded` bodies up to 2 KB, requires a valid `_csrf` field or `X-Console-Token` header from `GET /api/session`, refuses a foreign `Origin` or a `Sec-Fetch-Site` other than `same-origin` with `403`, and redirects only to paths on this server.
- **Paused banner**: While collection is off (`paused`) or waiting for the budget reserve (`budget-reserve`), every page shows a banner under the toolbar with the reason and the age of the data shown, and `/api/state` and `/healthz` report the same `collection` object (`state`, `enabled`, `pollIntervalMs`, `budgetReserve`, `source`, `message`, optional `resumeAt`).
- **Budget reserve**: Before each request, the client refuses to spend the REST or GraphQL pool below the reserve (capped at half the window's limit) until the window resets. A cycle that starts below the reserve is skipped and logged.
- **Cycle log**: Each live cycle writes one line to stderr: `automation-console: cycle v1 cycle=<n> outcome=ok|partial requests=<sent this cycle> not_modified=<304 hits this cycle> rest_remaining= rest_limit= rest_reset= graphql_remaining= graphql_limit= graphql_reset= errors= duration_ms= interval_s=`. Skipped and failed cycles and settings changes write `cycle v1 outcome=skipped|failed ...` and `settings v1 ...` lines.
- **ETag cache persistence**: Conditional-request ETags and bodies persist in `etag-cache.json` beside the artifact cache (atomic write at cycle end and on stop), so the first cycle after a restart answers from `304` responses, which do not count against the GitHub rate limit.

## Live monitor

The overview lists active repositories, high priority alerts, and failed delivery targets. Select a repository to apply that scope across topics. A combined report requires an explicit return to all repositories. Collection errors appear above the selected view.

- Start locally with realistic offline fixture data via `npm run dev` (`dashboard --serve --demo --pretty` under `node --watch`).
- Historical totals include this collector's eligible cached artifacts. Two machines can report identical open PRs and different historical costs or check counts. Compare each total with its own snapshot and avoid adding overlapping histories together.
- GET forms and links carry `view`, `tab`, `repo`, `q`, `filter`, `group`, `open`, `page`, `size` (`12`, `24`, `50`, or `100` rows), and `flash`. Searches match all words across visible cells and record details. The JSON API is unfiltered.
- Appearance uses `theme` (`auto`, `dark`, `light`), `accent` (`emerald`, `cyan`, `amber`, `slate`; legacy `green`/`blue`/`orange`/`gray` mapped), `signals` (`semantic`, `monochrome`), and `density` (`compact`, `comfortable`, `spacious`; legacy `regular`/`relaxed` mapped). Labels and shapes distinguish states in both signal modes. `pause=1` disables `<meta http-equiv="refresh">` on `/report`. Collector polling continues independently unless collection is switched off.
- Add a hub or view alias in `src/slices/dashboard/query.ts` and register hubs/widgets in `src/slices/dashboard/registries.ts`. Renderers read the normalized view model; source adapters and collection stay outside the renderer.

## Full report and static export

Rendered in deterministic triage-first order with zero external scripts, zero CDNs, a `<nav class="report-toc">` table of contents, and inline SVG visualizations:

1. **Header & Live Controls**: Title, subtitle, observed timestamp, fleet totals, overall tone badge, optional `<meta http-equiv="refresh">`, and links to `/`, `/api/state`, and `/healthz`.
2. **Active Bottlenecks & PR-Age Alerts** (`data-section="bottlenecks"`): Severity-ranked findings (`high`, `medium`, `low`) covering KPI breaches, `max-turns` and fallback-handoff waste spikes, sustained runner queue wait, `main`-red attribution, aging PRs, and blocked/draft PRs.
3. **Repository Status**: Per-repo open PR count, next PR, ready/wait/blocked counts, CI regressions, open PRs relative to limits, open ready issues, and oldest PR age.
4. **Delivery Exit Scorecard** (`data-section="dod-scorecard"`): 6 exit-criteria KPI cards with overall `Pass`, `Fail`, and `Pending` counters.
5. **Automation Stages**: All 7 active stages in canonical order (`intake`, `dossier`, `work`, `pr-pipeline`, `unblock`, `merge`, `sweep`) plus inline SVG pipeline chart.
6. **KPI Scorecard**: 15 metric cards (14 core + `runner-queue-wait` when queue samples exist) with inline SVG meter bars, stacked PR distribution bar, and history sparklines (`token-usage` displays `In / Out / [Reasoning] / Cache read / Cache write` and USD `Metered / OAuth`; includes `devex-phase-latency`, `review-rounds`, `revert-rework`, and `eval-baselines`).
7. **Empirical DevEx & Outer Loop** (`data-section="devex-outer-loop"`): 3-phase PR latency breakdown (`pushToApprovalMs`, `approvalToMergeMs`, `mergeToReleaseMs` with explicit `Pending` when absent), FIG B review rounds (`p50` / `p95` per repo and org-wide), FIG E full reverts & `fix:` fix-forward ratios (explicit, labeled, and silent reverts per 1k + monthly trend windows), and FIG D eval baselines (`recall`, `precision`, `baselinePass`, `casesEvaluated`, `lastRunAt`) + per-repo outer-loop adoption matrix (`incremental`, `unblock`, `redMainRecovery`, `telemetrySchedule`, `policyFile`).
8. **Quota, Spend & Waste Breakdown** (`data-section="spend-waste"`): Category split (`Automation`, `Evals`, `Maintenance`), `Metered vs OAuth Subscription` (`API-equiv`), waste and loop diagnostics (`max-turns` hits/cost, fallback handoffs/pre-handoff spend, failed-run spend, top `handoffReasons`), Spend by Lane table, and Spend by Credential / Spend by Model tables.
9. **Live Validation & Health Checks**: 8 checks (`auth-token`, `repo-discovery`, `rate-limit`, `collector-health`, `config-conventions`, `unattended-merge`, `pr-age`, `telemetry-freshness`).
10. **Repo Conventions & Stage Coverage (`automation.json`)** (`data-section="repo-conventions"`): Per-repo config validity, enabled stages, work admission watermarks, default harness, configured reviewers, and execution mode.
11. **Micro Perf-Budget Top Offenders** (`data-section="perf-offenders"`): Top 10 slowest checks/jobs exceeding execution `perfBudget.budgetMs`, with duration, overage, and sanitized external run link.
12. **Correlated Traces** (`data-section="traces"`): Newest 60 correlated spans deduplicated by `(traceId, spanId)` (with full dataset pointer to `/api/state`).
13. **Worktree Audit (Read-Only)** (`data-section="worktrees"`): Top 50 actionable-first local worktrees (`dirty`, `locked`, `prunable`, `stale`, `detached`).

## KPI Definitions

### Delivery Exit Scorecard (6 Exit KPIs)

- **End-to-end lead time (`e2e-lead-time`)**: Target `p50 < 45m / p90 < 3h` over merged PRs (`created_at -> merged_at`).
- **Failed and repeated PR checks (`pr-ci-reliability`)**: Target `raw fail < 15% & circular holds 0` combining `pr-pipeline` stage run failure rate and `prCiHoldChurn.rechecksAfterHold`.
- **Queue removals and main branch failures (`merge-queue-health`)**: Target `MQ eviction < 5% & main red < 15m/7d`. Tracks merge-queue gate workflows via denylist and 7-day contiguous default-branch failure-to-recovery intervals with per-repo `mainRedByRepo` attribution (`[{ repository, durationMs, intervals }]`, sorted descending by `durationMs`). Fails closed (`pending`) when 7-day history coverage is incomplete.
- **Peak GitHub API use (`github-token-peak`)**: Target `peak < 50%` peak GitHub REST/GraphQL rate-limit utilization ratio.
- **Autonomous Merge Share (`autonomous-merge-share`)**: Target `>= 98% (lane-eligible)`. Gates on `laneEligibleAutonomousMergeShare` (autonomous/bot PRs merged without manual intervention divided by lane-eligible PRs, excluding human-authored PRs from the denominator) while surfacing all-PR autonomous merge share and excluded human-authored count as informational detail.
- **Ready issues and high alerts (`issue-burndown`)**: Target `0 open ready issues / 0 high alerts` across monitored repositories.

### Execution Check duration budget vs Runner Queue Wait

- **Perf Budget (`perfBudget`)**: Measures actual job execution duration (`execDurationMs = Math.max(0, updatedMs - runStartedMs)`) against `budgetMs` (default `300_000ms` / 5m) after deduplicating OTel `checks` lane-outcomes against matching workflow runs.
- **Runner Queue Wait (`runnerQueueWait`)**: Measures runner dispatch wait (`queueWaitMs = Math.max(0, runStartedMs - createdMs)`) separately from job execution so queue delays never inflate `perfBudget`. Emits `kpi-runner-queue-wait` bottleneck when sustained queue wait exceeds `300_000ms` (5m) (at least 2 breaching runs or `p50 > 300_000ms`).

### Telemetry Collection & Spend/Waste Coverage

- **Paginated OTel Artifacts & Disk Cache**: Paginates `/actions/artifacts?per_page=100&page=<n>` up to 10 pages (stopping early on expired or pre-cutoff pages, default cap 200 cold artifacts per repo) with ETag 304 caching and a bounded JSONL disk cache (`$XDG_STATE_HOME/automation-console/artifact-cache.jsonl` or `~/.local/state/automation-console/artifact-cache.jsonl`, max 400 entries per repository and 6000 in total; when the total is full, the repository holding the most entries gives up its oldest, so one busy repository cannot evict the others; 7-day TTL, atomic write, disabled in tests unless `cacheFilePath` is passed).
- **AI Eval & Maintenance Workflows**: Maps `pr-run-plugin-evals`, `upstream-apply-changelog`, `run-mutation-tests`, `tidy-code`, `scan-architecture`, `measure-skill-edit`, `file-demotion-issues`, and `analyze-telemetry` into `spendByCategory` (`evals`, `maintenance`) and `spendByLane` without altering the 7 core automation lifecycle stages.
- **Span Deduplication**: Correlated traces deduplicate paired OTLP `resourceSpans` and `lane-outcome` records sharing `(traceId, spanId)` so stage duration samples never double.

### Empirical DevEx & Outer Loop KPIs

- **3-Phase DevEx Latency (`devexLatency`)**: Decomposes PR delivery into `pushToApprovalMs` (first push/PR created to first green review verdict), `approvalToMergeMs` (green verdict to merged on `main`), and `mergeToReleaseMs` (merged on `main` to release/deployment run; explicit `null` and `pendingReleaseCount` when absent, never `NaN`) with `p50Ms` / `p90Ms` per phase.
- **Review Rounds (`reviewRounds`)**: Computes org-wide and per-repository `reviewRoundsP50`, `reviewRoundsP95`, and `maxReviewRounds` (distinct review iterations per merged PR). Emits `kpi-review-rounds` bottleneck when `p95 >= 7` (`high` at `>= 12`).
- **Full Reverts & Fix-Forward Rework (`postMergeRevert`)**: Paginates closed PRs up to 300 entries (3 pages of 100) per repo and tracks genuine explicit revert PRs (filtering out revert-tooling false positives such as `feat: add silent-revert detector`), `post-merge: reverted` labels, silent-revert canary findings, and `fix:`/`hotfix:` fix-forward ratios per repository (`byRepo`) and monthly window (`byWindow`).
- **Outer Loop & Eval Baselines (`evalBaselines`, `outerLoopAdoption`)**: Ingests `automation-evals-*` (`eval-summary.v1.json`) and OTel `evals` artifacts (`recall`, `precision`, `baselinePass`, `casesEvaluated`, `lastRunAt`) and derives per-repo outer-loop adoption (`incremental`, `unblock`, `redMainRecovery`, `telemetrySchedule`, `policyFile`) from `automation.json`, active workflows, and `docs/review/{policy,owner-threat-model}.md`. Emits `kpi-eval-baseline` (`high`) when any eval suite fails its baseline.

### KPI Scorecard Cards (15 Cards)

`e2e-lead-time`, `autonomous-merge`, `wip-conwip`, `ci-hold-churn`, `merge-queue`, `token-usage`, `perf-budget`, `open-prs-blockers`, `rate-limit-headroom`, `skip-repeat`, `devex-phase-latency`, `review-rounds`, `revert-rework`, `eval-baselines`, and `runner-queue-wait` (when runner queue wait samples are present).

## Architectural & Runtime Invariants

- **Pure vs I/O slices**: `shared/` and pure slices (`watch-pr`, `status`, `bottlenecks`, `dashboard`, `trace`) stay strictly zero-I/O (zero Node builtins, zero `fetch()`).
- **Vertical slice isolation**: Cross-slice imports target only `shared/` or `slices/<target>/index.ts`; top-level `test/*.test.ts` suites also import slices only via `index.ts` barrels; zero external workspace or relative cross-package imports; zero circular imports.
- **Standalone execution**: Mirrored `schemas/v1/*.schema.json` + pure `src/shared/contracts/` keep runtime and tests 100% self-contained with zero `node_modules` dependency; keep `bin/automation-console.mjs` as a minimal ESM entrypoint shim into native `.ts`.
- **Size budgets**: Every `src/` module stays strictly `< 400 LOC`; every file in the package stays `<= 1000` lines.
- **Rendering safety & CSP**: Strict HTML escaping on all dynamic fields, sanitized URL schemes (`https:`, `http:`, single-leading-slash relative paths), zero `<script>` tags on static reports, external `<script type="module" src="/app.js"></script>` (`script-src 'self'`) and `<link rel="stylesheet" href="/styles.css">` on the live loopback UI, zero `NaN` or `undefined` strings, zero em-dashes (`U+2014`).
- **Live SSE, Artifacts & HIL routes**: Loopback-only (`127.0.0.1` / `::1`) server with strict `Host`/`Origin` + per-session `X-Console-Token` CSRF guards, `GET /api/events` SSE live updates + heartbeats, `/api/runs/:id/{transcript,result}` secret-scrubbed artifact inspection, and opt-in allowlisted `POST /api/hil/{dispatch,signal}` via `execFile('gh', ..., { shell: false })`.
- **Live verification gate**: Run `npm run verify -- --url http://127.0.0.1:8775 --wait-ready-ms 15000` (or `node scripts/verify-live.ts`) to verify 18 live checks: HTTP 200, valid `schemaVersion: 1` JSON schemas, `Pending: 0`, zero `NaN`/`undefined`, bounded response latency across `/healthz`, `/`, `/trends.html`, `/report`, `/styles.css`, `/report.css`, `/favicon.svg`, `/app.js`, `/api/state`, `/api/bottlenecks`, `/api/status`, `/api/traces`, `/api/worktrees`, `/api/fragment`, `/api/runs`, `/api/session`, `HEAD /api/events` (`text/event-stream`), security headers (`CSP`, `X-Frame-Options`, `X-Content-Type-Options`), and `421` invalid `Host` rejection.
- **Fast local CI parity**: Run `npm run check:diff` before pushing. It checks changed files with Biome formatting/lint, Biome complexity, the ban on comparing with a boolean literal, and Knip dead-code filtering, and holds the whole repository to the Biome and Knip ceilings in `.github/static-analysis-ratchets.json`.

## Interpreting coverage

- The collector reads up to 50 open PRs in descending update order, 100 check runs, 100 review threads or 100 fallback reviews per PR, and five pages of 100 open issues with ten fields each. Review results require the same PR and head revision. Unverified results cannot establish readiness. Use the next collection to retry. An unchanged limit can continue to exclude older records.
- Check repository `gaps`, `stale`, `lastSuccessAt` and `defaultLimit` before relying on counts. Existing numeric fields retain their shape. An unknown ready count can have a numeric placeholder of zero. PRs include drafts. They do not establish admission, claims or available capacity. A configured stage does not establish permission.
- The collector records start, completion, last successful collection, elapsed milliseconds per step, cache size in entries and `historyLimits`. The latter lists sources limited by paging or download budgets. General runs cover 50 entries, dedicated workflows 10, closed PRs up to 300 entries (3 pages of 100), main branch up to five pages, and artifacts the configured search and download limits. Historical usage totals can overlap across machines. Compare run and attempt IDs before aggregating.
- Every JSON route ignores dashboard filters and scrubs sensitive tokens/secrets before output. HIL dispatch/signal writes remain fail-closed unless repositories are explicitly allowlisted.
