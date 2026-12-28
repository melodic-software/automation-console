# automation-console

Local-first real-time automation console and human-in-the-loop dashboard for GitHub repositories (SSE events, live transcript inspection, DORA/Rework trends, and safe local HIL actions).

## Overview

- **Zero runtime dependencies:** Runs directly on Node.js `>=24.0.0` via native erasable TypeScript (`bin/automation-console.mjs`) without installing `node_modules`.
- **Loopback Web UI & SSE:** Serves `127.0.0.1` / `::1` only with strict Host/Origin + `X-Console-Token` CSRF guards, `GET /api/events` SSE streaming, secret-scrubbed `/api/runs` inspection, and opt-in allowlisted `POST /api/hil/{dispatch,signal}` routes.
- **Documentation:** See [`docs/quickstart.md`](docs/quickstart.md), [`docs/configuration.md`](docs/configuration.md), [`docs/architecture.md`](docs/architecture.md), and [`FEATURES.md`](FEATURES.md).

## Quick Start

Run `npm run setup` after cloning. The CLI can also fetch missing [shared files](https://github.com/melodic-software/standards/blob/main/components/shared-files/README.md) on first use with Git and Node alone.

```bash
npm run dev
node bin/automation-console.mjs --help
node bin/automation-console.mjs status --org <org> --pretty
node bin/automation-console.mjs dashboard --serve --org <org>
```

## Development Checks

```bash
npm run check
npm run check:diff
npm run test:arch
npm run verify -- --url http://127.0.0.1:8775 --wait-ready-ms 15000
```

## License

No license is chosen yet, so nobody else may use what is here.
