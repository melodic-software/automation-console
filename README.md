# automation-console

Local-first real-time automation console and human-in-the-loop dashboard for GitHub repositories (SSE events, live transcript inspection, DORA/Rework trends, and safe local HIL actions).

## Overview

- **Zero runtime dependencies:** Runs directly on Node.js `>=24.0.0` via native erasable TypeScript (`bin/automation-console.mjs`) without installing `node_modules`.
- **Loopback Web UI & SSE:** Serves `127.0.0.1` / `::1` only with strict Host/Origin + `X-Console-Token` CSRF guards, `GET /api/events` SSE streaming, secret-scrubbed `/api/runs` inspection, and opt-in allowlisted `POST /api/hil/{dispatch,signal}` routes.

## Quick Start

Needs Node.js `>=24` and Git. Run `npm run setup` after cloning, and before going offline. The CLI can also fetch missing [shared files](https://github.com/melodic-software/standards/blob/main/components/shared-files/README.md) on first use. The demo then uses bundled fixtures, with no token or network:

```bash
npm run dev
```

Open `http://127.0.0.1:8775`. To monitor a GitHub organization, pass a token:

```bash
GH_TOKEN="$(gh auth token)" node bin/automation-console.mjs dashboard --serve --org <org>
GH_TOKEN="$(gh auth token)" node bin/automation-console.mjs status --org <org> --pretty
```

`node bin/automation-console.mjs --help` lists the commands and token sources, and `<command> --help` lists each command's options.

To refresh on push events from a WebSocket feed:

```bash
node bin/automation-console.mjs dashboard --serve --org <org> --interval 300 --reconcile-interval 900 \
  --event-cmd 'node bin/automation-console.mjs event-bridge --url wss://example.org/events'
```

To write your own event producer, see [`event-source-port.ts`](src/slices/daemon/event-source-port.ts). `/healthz` shows the state of the feed and its last error under `eventSource`.

## Releasing a held PR

With HIL writes allowed (`--hil-repo` or `--hil-org`), open a `needs-human` PR under **Needs You → Held**, check its reason and commit, select **Release Hold** and confirm. This posts `/release-hold <head SHA>`. The comment alone starts no CI run, and the console never removes the label: remove `needs-human` on GitHub to start the review. CI puts it back if it does not accept the request.

## Reading the numbers

- Check a repository's `gaps`, `stale`, `lastSuccessAt` and `defaultLimit` before relying on its counts. An unknown ready count can show as zero.
- PR counts include drafts. They do not establish admission, claims or available capacity, and a configured stage does not establish permission.
- Collection is bounded by page and download limits (`historyLimits` lists the limited sources), so older records can stay excluded.
- Historical totals cover this collector's cached artifacts. Compare each total with its own snapshot, and compare run and attempt IDs before adding totals from two machines.

## Development Checks

```bash
npm run check
npm run check:diff
npm run test:arch
npm run verify -- --url http://127.0.0.1:8775 --wait-ready-ms 15000
```

## License

No license is chosen yet, so nobody else may use what is here.
