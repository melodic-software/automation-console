# automation-console

Local-first real-time automation console and human-in-the-loop dashboard for `melodic-software` repositories (SSE events, live transcript inspection, DORA/Rework trends, and safe local HIL actions).

## Overview

- **Zero runtime dependencies:** Runs directly on Node.js `>=24.0.0` via native erasable TypeScript (`bin/automation-console.mjs`) without installing `node_modules`.
- **Loopback Web UI & SSE:** Serves `127.0.0.1` / `::1` only with strict Host/Origin + `X-Console-Token` CSRF guards, `GET /api/events` SSE streaming, secret-scrubbed `/api/runs` inspection, and opt-in allowlisted `POST /api/hil/{dispatch,signal}` routes.
- **Contracts & invariants:** See [`FEATURES.md`](FEATURES.md) for endpoints and KPI definitions, [`automation.json`](automation.json) for automation policy, and [`AGENTS.md`](AGENTS.md) for contributor workflow rules.

## Quick Start

```bash
node bin/automation-console.mjs --help
node bin/automation-console.mjs status --org melodic-software --pretty
node bin/automation-console.mjs dashboard --serve --org melodic-software
```

## Development Checks

```bash
npm test
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run verify
```
