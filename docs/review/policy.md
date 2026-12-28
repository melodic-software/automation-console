# Review policy

Repository-specific review policy for `melodic-software/automation-console` (public, zero-runtime-dependency Node.js `>=24` loopback real-time automation console and human-in-the-loop dashboard). Inherits the organization four-axis baseline and owner stop contract in [`standards/review/policy-defaults.md`](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md).

## Risk

- **Loopback and CSRF boundaries:** The HTTP/SSE server must bind strictly to loopback (`127.0.0.1` / `::1`) and preserve Host/Origin validation, `X-Console-Token` CSRF protection, strict Content-Security-Policy headers (`default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self'`, and `media-src 'self'` strictly for the authenticated loopback run-artifact media proxy), `Cache-Control: no-cache` on HTML views, and opt-in allowlisted `POST /api/hil/{dispatch,signal,cancel-run}` / `DELETE /api/hil/{runs,artifacts}` guards.
- **Secret scrubbing and XSS safety:** Transcript and run-log inspection (`/api/runs`, `/api/events`, static `/report` export) must scrub secrets before rendering or exporting and avoid unsafe DOM injection.
- **Public-repository hygiene:** Never commit live org tokens, private repository secrets, or machine-specific paths in fixtures or tests.

## Architecture

- **`FEATURES.md` hard invariants:** Enforce zero runtime dependencies (Node.js `>=24` native erasable TypeScript only), `< 400` lines per `src/` file, strict pure-vs-I/O vertical-slice isolation verified by `npm run test:arch`, and zero `NaN`/`undefined` rendered in API payloads or UI panels.
- Check `/api/state`, `/api/bottlenecks`, and CLI JSON output for compatibility. Keep `npm run check && npm run test:arch && npm test` green.
- Review revisions in [`shared-files.json`](../../shared-files.json) as code changes. See the [shared files guide](https://github.com/melodic-software/standards/blob/main/components/shared-files/README.md).

## Decisions

- Escalate changes that add runtime dependencies, relax loopback/CSRF/HIL security boundaries, alter KPI definitions, break API or CLI response contracts, or introduce major new dashboard hubs.
- Routine collector fixes, KPI/UI bug fixes, fixture updates, and additive schema fields within settled invariants proceed autonomously.

## Break-glass

- Red-`main` recovery reverts and urgent loopback-security or secret-scrubbing fixes labeled `break-glass` may bypass non-security ceremony once `npm run check`, `npm run test:arch`, and `npm test` pass.
- Break-glass never relaxes loopback binding, CSRF/CSP guards, secret scrubbing, or `docs/review/policy.md` self-edit review.
