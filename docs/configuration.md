# Configuration Reference

Configuration precedence for live server settings is CLI flags, then environment variables, then `--config <file>`, then built-in defaults. Runtime settings saved via `POST /settings` persist in `settings.json` beside the artifact cache and override startup defaults until reset.

## CLI Config File (`--config <path>`)

Pass a JSON object with any subset of the validated keys (unknown keys fail fast with `RangeError`):

```json
{
  "org": "acme-org",
  "registryRepo": "acme-org/standards",
  "repositories": [
    { "owner": "acme-org", "repo": "api", "defaultBranch": "main", "maxConcurrent": 3 }
  ],
  "pollIntervalMs": 60000,
  "enabled": true,
  "budgetReserve": 2000,
  "collectRunnerBilling": false,
  "since": "2026-12-01T00:00:00Z"
}
```

Also accepted: `orgs`, `user`, `users`, `enterprise`, `enterprises`, `githubHost`, `apiVersion`, `registryReposByOwner`, `actionsMonthlyBudgetUsd`, `orgVariablePrefixes`, `failoverWorkflow`, `failoverRepository`, `failoverTargetTiers`, `failoverRollbackTier`, `ccarUrl` (loopback-only `127.0.0.1` / `::1` / `localhost`), and `configPath` on a `repositories` entry.

`failoverWorkflow` (including from `--config`) extends the HIL dispatch allowlist for `failoverRepository`, or for every `--hil-repo` repository when `failoverRepository` is unset. An explicit workflow allowlist is not extended. When `failoverTargetTiers` is set, dispatch accepts only those `target-tier` values plus the rollback tier.

Pass network bind and display options on the command line (`--host`, `--port`, `--theme`). Security note: `tokenCmd` is rejected in `--config` files and must be passed explicitly on the command line via `--token-cmd` to prevent untrusted config files from executing arbitrary commands.

## Environment Variables

| Variable | Effect | Default |
| --- | --- | --- |
| `GH_TOKEN` / `GITHUB_TOKEN` | GitHub API token for `github.com` and `*.ghe.com` (highest priority after `--token-cmd`) | unset |
| `GH_ENTERPRISE_TOKEN` | GitHub API token for any other `githubHost` / `--github-host` | unset |
| `GH_TOKEN_PROVIDER` | Provider forwarded to `gh-token-exec` when resolving tokens | unset |
| `AUTOMATION_CONSOLE_ALLOW_GH_AUTH_FALLBACK` | Set to `1` to allow `gh auth token` fallback when `gh-token-exec` is installed but returns no token (when it is not installed, the fallback is automatic) | unset |
| `AUTOMATION_CONSOLE_EVENT_TOKEN` | Optional bearer token for the WebSocket event bridge | unset |
| `AUTOMATION_CONSOLE_INTERVAL` | Default poll interval in seconds (positive integer; runtime `POST /settings` clamps `30` to `3600`) | `60` |
| `AUTOMATION_CONSOLE_ENABLED` | Initial collection state (`on` or `off`) | `on` |
| `AUTOMATION_CONSOLE_BUDGET_RESERVE` | Minimum remaining REST/GraphQL quota kept in reserve | `2000` |
| `AUTOMATION_CONSOLE_RUNNER_BILLING` | Opt into cached `/actions/runs/{id}/timing` GitHub Actions runner-minute telemetry (`on`/`true`/`1` or `off`/`false`/`0`; strictly `$0.00`, LRU-cached per completed run) | `off` |
| `AUTOMATION_CONSOLE_HIL_ORG` | Comma/space-separated GitHub organizations whose discovered repositories are allowlisted for HIL actions (used only when neither `--hil-repo` nor `--hil-org` is passed on the CLI) | unset |
| `XDG_STATE_HOME` | Base directory for `automation-console/{etag-cache.json,artifact-cache.jsonl,runner-billing-cache.json,settings.json}` | `~/.local/state` |

## Token Resolution Order

1. Explicit `--token-cmd <cmd>` (argv only, never from `--config`).
2. `GH_TOKEN` environment variable.
3. `GITHUB_TOKEN` environment variable.
4. `gh-token-exec` (honoring `GH_TOKEN_PROVIDER`).
5. `gh auth token` when `gh-token-exec` is not installed (`ENOENT`) or `AUTOMATION_CONSOLE_ALLOW_GH_AUTH_FALLBACK=1`.

Steps 2 to 5 apply only to `github.com` and `*.ghe.com`. For any other host, only `--token-cmd` and then `GH_ENTERPRISE_TOKEN` are used; if neither yields a token, the command stops with an error before sending any request, so a config file cannot redirect a github.com token to another server.

## Push events

Use `--event-cmd` on the command line to start a shell-free NDJSON producer. For a WebSocket feed, set `AUTOMATION_CONSOLE_EVENT_TOKEN` in the environment if authentication is required. Keep credentials out of the URL and command. Authenticated connections require `wss://` outside loopback.

```bash
node bin/automation-console.mjs dashboard --serve --org acme-org --interval 300 --reconcile-interval 900 \
  --event-cmd 'node bin/automation-console.mjs event-bridge --url wss://example.org/events'
```

The bridge signals `{"type":"event-source:ready"}` on open and forwards text events such as `{"type":"refresh","repository":"acme-org/api"}`. A plain CloudEvent producer becomes ready on its first valid event. An explicit `event-source:disconnected` frame or process exit restores normal polling immediately. The bridge retries its socket with jitter, and the daemon restarts a failed producer with capped exponential backoff. Inspect `eventSource` in `/healthz` or `collector.eventSource` in the snapshot for state, last event time, reconnect count and last error.

## Safe Human-in-the-Loop (HIL) Opt-In

Write endpoints (`POST /api/hil/dispatch`, `POST /api/hil/signal`, `POST /api/hil/issue`, `POST /api/hil/rerun-job`, `POST /api/hil/async-resume`, and `POST /api/hil/release-hold`) fail closed unless repositories are explicitly allowlisted with `--hil-repo <owner/repo>` (repeatable) or discovered repositories in an organization are opted in via `--hil-org <org>` (or `AUTOMATION_CONSOLE_HIL_ORG`, used only when neither `--hil-repo` nor `--hil-org` is passed). Every mutation requires same-origin loopback headers plus the per-session `X-Console-Token` from `GET /api/session`. Read-only `GET /api/entity/pr` and `GET /api/entity/issue` allow inspection of discovered or configured repositories without enabling HIL write mutations.

In **Needs You → Held**, open a PR with `needs-human`, check its reason and commit, then select **Release Hold** and confirm. The console rechecks the live head and label before posting `/release-hold <full head SHA>`. A changed head returns HTTP 409 and a missing hold returns HTTP 400. The comment alone starts no CI run, and the console never removes the label. Remove `needs-human` on GitHub to start the review. CI puts it back if it does not accept the request. **System → Collection health** shows observed `semanticClassifier` and `spec-verify` check counts when present, without skipped checks.

Without an explicit workflow allowlist, an active workflow found in the repository can be dispatched only if its file name matches the rule in `src/slices/web-ui/hil-dispatch-rule.ts`. That rule does not read the vendored vocabulary, so a new name there adds nothing to the list.

## Vendored Contracts

`ci-workflows` owns `schemas/v1/*.schema.json` (except `ratchet-overrides.schema.json`) and `schemas/automation-config-resolver/`, its `automation.json` parser compiled to JavaScript. `standards` owns `schemas/github-actions-conventions/vocabulary.json` and `schemas/v1/ratchet-overrides.schema.json`, distributed automatically via `standards-sync`.

`.github/workflows/maintenance-check-upstream-drift.yml` calls `melodic-software/ci-workflows/.github/workflows/maintenance-sync-config-resolver.yml@main` to verify upstream parity; to refresh locally from a `ci-workflows` checkout at `main`:

```bash
node /path/to/ci-workflows/packages/automation-core/scripts/build-consumer-bundle.mjs \
  --sync --source /path/to/ci-workflows \
  --resolver-dir schemas/automation-config-resolver \
  --schemas-dir schemas/v1 --layout shared --manifest \
  --slice retry-policy --slice pr-snapshot --slice telemetry-primitives
```
