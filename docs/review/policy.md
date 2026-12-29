# Review policy

Repository-specific review policy for `melodic-software/automation-console` (public, zero-runtime-dependency loopback real-time automation console and human-in-the-loop dashboard). Inherits the organization four-axis baseline and owner stop contract in [`standards/review/policy-defaults.md`](https://github.com/melodic-software/standards/blob/main/standards/review/policy-defaults.md).

## Risk

- **Loopback and CSRF boundaries:** The HTTP/SSE server must bind strictly to loopback (`127.0.0.1` / `::1`) and preserve Host/Origin validation, `X-Console-Token` CSRF protection, strict deny-by-default Content-Security-Policy headers (`default-src 'none'`, with only `'self'` sources allowed per type, and media restricted to the authenticated loopback run-artifact media proxy), no-cache HTML views, and opt-in allowlisted human-in-the-loop mutation guards (`POST /api/hil/{dispatch,signal,cancel-run}` and `DELETE /api/hil/{runs,artifacts}`).
- **Secret scrubbing and XSS safety:** Transcript and run-log inspection (`/api/runs`, `/api/events`, static `/report` export) must scrub secrets before rendering or exporting and avoid unsafe DOM injection.
- **Public-repository hygiene:** Never commit live org tokens, private repository secrets, or machine-specific paths in fixtures or tests.

## Architecture

- **Hard invariants:** Enforce zero runtime dependencies, strict pure-vs-I/O vertical-slice isolation, and zero `NaN`/`undefined` rendered in API payloads or UI panels.
- Check `/api/state`, `/api/bottlenecks`, and CLI JSON output for compatibility.
- Review revisions in [`shared-files.json`](../../shared-files.json) as code changes. See the [shared files guide](https://github.com/melodic-software/standards/blob/main/components/shared-files/README.md).

## Decisions

- Escalate changes that add runtime dependencies, relax loopback/CSRF/HIL security boundaries, alter KPI definitions, break API or CLI response contracts, or introduce major new dashboard hubs.
- Routine collector fixes, KPI/UI bug fixes, fixture updates, and additive schema fields within settled invariants proceed autonomously.

## Break-glass

- Red-`main` recovery reverts and urgent loopback-security or secret-scrubbing fixes labeled `break-glass` may bypass non-security ceremony once local checks and tests pass.
- Break-glass never relaxes loopback binding, CSRF/CSP guards, secret scrubbing, or `docs/review/policy.md` self-edit review.
