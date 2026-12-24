---
name: verify-automation-console
description: Proof-gated Playwright browser E2E verification for the Automation Console UI, CSP, terminal persistence, and responsive layouts.
---

# Verify Automation Console

Run live loopback Playwright verification before merging UI, CSS, client ESM, or HTTP route changes in `automation-console`.

## Preconditions

1. Start the console bound exclusively to loopback (`127.0.0.1`) using offline `--demo` fixtures or the local systemd unit:
   - Offline fixture preview: `node bin/automation-console.mjs dashboard --serve --demo --host 127.0.0.1 --port 8776`
   - Live service: `http://127.0.0.1:8775`
2. Confirm HTTP contract baseline first:
   - `npm run verify -- --url <BASE_URL> --wait-ready-ms 15000`
   - Verify `GET /` returns `Cache-Control: no-cache`, `X-Content-Type-Options: nosniff`, and CSP including `media-src 'self'` without `'unsafe-inline'`.
   - Verify `GET /api/state` returns `Cache-Control: no-store`.

## Browser Verification Matrix

Execute in headless Chromium via Playwright across **both** viewports (`1440x900` desktop and `1024x768` narrow) and **both** themes (`data-theme="dark"` and `data-theme="light"`):

1. **Zero Runtime Errors:** Assert `0` `pageerror`, `0` console errors, `0` CSP violations, and `0` unexpected `>= 400` network responses (including `/app/entity-evidence.js`, `/app/ad-hoc-modal.js`, `/app/run-tracker.js`).
2. **3+1 Navigation & All 5 System Tabs:**
   - Walk `Inbox` (`/`), `Sessions` (`/?view=sessions`), `Runs` (`/?view=runs`), and `System` (`/?view=system`) across all 5 tabs: `Incidents`, `Fleet & Levers`, `Spend & Waste`, `Delivery & Traces`, `Worktrees & CCAR`.
   - Assert zero document horizontal overflow (`document.documentElement.scrollWidth <= window.innerWidth`) and zero clipped table headers or action columns (`table.scrollWidth <= tableShell.clientWidth` at `1024x768` on `Inbox` and `System: Incidents`).
3. **Focus Review & Docked Inspector (`420px` + Expanded):**
   - Open an Inbox PR/issue item in the docked inspector; switch across all 3 APG tabs (`Evidence`, `Diff`, `Brief & log`).
   - Assert `[role="tabpanel"]` scroll width does not clip prose or `+N / -M` diff counters inside the docked `420px` drawer (`scrollWidth <= clientWidth` outside horizontally scrollable `<pre>` code blocks).
   - Toggle **Focus** full-canvas expand, verify `#main` hides cleanly, and verify closing or navigating clears `.focus-expanded` so `#main` is visible again.
4. **Run Cloud Task Composer (`<dialog>`):**
   - Click `+ Run task` in the topbar or `Runs` view; verify the native `<dialog>` opens (or shows clear `--hil-repo` guidance in read-only mode) and exposes all 6 capability chips (`simplify-code`, `tidy-code`, `scan-architecture`, `doc-ablation`, `retro-audit`, `perf-hill-climb`), execution mode (`readonly` / `draft-pr`), and bounded `task_instructions`.
5. **Persistent Terminal Stage:**
   - On `Sessions`, verify terminal workspace mounts cleanly and switching to `Inbox` / `Runs` / `System` and back does not tear down active sessions when terminal dock is enabled.

## Required Evidence Bundle

Upload verification evidence to the PR / workflow run artifact (never commit binaries to git):

- Desktop (`1440x900`) and narrow (`1024x768`) screenshots (`.png`) covering Light and Dark themes across `Inbox`, Focus Review, `Runs`, and `System`.
- Playwright walkthrough recording transcoded to browser-playable H.264 `.mp4` (`yuv420p`, `+faststart`) playable through `/api/runs/:repo/:runId/artifacts/:artifactId/media`.
- Short JSON or Markdown summary reporting viewport pass/fail counts, error counts, and overflow measurements.
