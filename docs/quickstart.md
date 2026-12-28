# Quickstart

Launch the `automation-console` Web UI offline in seconds with deterministic fixture data, or connect it to a live GitHub organization.

## Prerequisites

- Node.js `>= 24.0.0`.
- Git and network access for the first [shared files](configuration.md#shared-files) fetch. Run `npm run setup` before going offline.

## 1. Offline Demo Mode (Zero Credentials)

Start the live-reloading local Web UI backed by realistic multi-repo fixture snapshots, traces, and bottlenecks:

```bash
npm run dev
```

Or run directly without `npm`:

```bash
node bin/automation-console.mjs dashboard --serve --demo --pretty
```

Open `http://127.0.0.1:8775` in a browser. The demo server binds to loopback only and requires no GitHub token or network access.

## 2. Run a Live Organization Monitor

Provide a GitHub token via `GH_TOKEN` or `GITHUB_TOKEN` (for other sources, see [Token Resolution Order](configuration.md#token-resolution-order)):

```bash
GH_TOKEN="$(gh auth token)" node bin/automation-console.mjs dashboard --serve --org <org-name>
```

For a single CLI snapshot without starting the HTTP server:

```bash
GH_TOKEN="$(gh auth token)" node bin/automation-console.mjs status --org <org-name> --pretty
```

## 3. Verify a Running Server

Check all 18 live checks (`/healthz`, HTML views, stylesheets/assets, `schemaVersion: 1` JSON APIs, `HEAD /api/events`, security headers, and `421` invalid `Host` rejection), waiting up to 15 seconds for cycle #1 to finish:

```bash
npm run verify -- --url http://127.0.0.1:8775 --wait-ready-ms 15000
```

## 4. Explore CLI Subcommands

```bash
node bin/automation-console.mjs --help
node bin/automation-console.mjs dashboard --help
node bin/automation-console.mjs serve --help
node bin/automation-console.mjs status --help
node bin/automation-console.mjs bottlenecks --help
node bin/automation-console.mjs trace --help
node bin/automation-console.mjs worktree-audit --help
```
