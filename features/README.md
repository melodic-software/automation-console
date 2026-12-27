# Automation Console Feature Registry

Compact index of operator-facing surfaces in `@melodic-software/automation-console`. Authoritative HTTP routes, KPI formulas, and architectural invariants live in [`FEATURES.md`](../FEATURES.md) (single source of truth).

| Surface | Route / Entry | Key Capabilities | Verification |
| --- | --- | --- | --- |
| **Inbox** | `/` (`?view=needs-you`) | Actionable PR/issue triage, `+ New issue`, `Browse issues`, Signal coverage popover, draft isolation | [`verify-automation-console`](../.claude/skills/verify-automation-console/SKILL.md) |
| **Focus Review** | `?open=<repo>#<n>` | Docked (`420px`) & full-canvas Focus mode, 3 APG tabs (`Evidence`, `Diff`, `Brief & log`), inline H.264 `<video>` / image / report gallery, failure-first checks w/ `↻ Rerun` & deploy lock reasons, sticky `handoffCheckpoint` decision dock w/ 5s Undo | [`verify-automation-console`](../.claude/skills/verify-automation-console/SKILL.md) |
| **Sessions** | `/?view=sessions` | Persistent local HITL xterm.js terminal stage surviving hub navigation, workspace picker, shared tmux attach, local host capacity | [`verify-automation-console`](../.claude/skills/verify-automation-console/SKILL.md) |
| **Runs** | `/?view=runs` | Live SSE stage stream, `+ Run task` (`ad-hoc-agent.yml`) composer w/ 6 capability chips (`simplify-code`, `tidy-code`, `scan-architecture`, `doc-ablation`, `retro-audit`, `perf-hill-climb`), synchronous `return_run_details` Run Tracker, Cancel/Delete & inline artifact preview | [`verify-automation-console`](../.claude/skills/verify-automation-console/SKILL.md) |
| **System** | `/?view=system` | Ambient bottom-rail trigger (lights up only on incidents/degraded health) opening 5 tabs: `Incidents`, `Fleet & Levers`, `Spend & Waste`, `Delivery & Traces`, `Worktrees & Diagnostics` | [`verify-automation-console`](../.claude/skills/verify-automation-console/SKILL.md) |
| **Loopback Media Proxy** | `/api/runs/:repo/:runId/artifacts` & `/media` | Same-origin / `X-Console-Token` fail-closed artifact listing and `Range` (`206`/`416`) streaming (`50 MiB` cap, ZIP + raw support, MIME allowlist, text secret scrubbing, `nosniff`, `media-src 'self'`) | `src/slices/web-ui/m1-media-and-run-controls.test.ts` |
