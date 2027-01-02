import assert from "node:assert/strict";
import { test } from "node:test";

import { analyzeBottlenecks } from "../bottlenecks/index.ts";
import { computeFleetStatus } from "../status/index.ts";
import { queryTraces } from "../trace/index.ts";
import { type DashboardSnapshot, renderDashboardHtml, startDashboardServer } from "./index.ts";
import { readChunksUntil } from "./test-server.ts";

const observedAt = "2026-12-08T01:23:45Z";
const SSE_TIMEOUT_MS = 10_000;

function fixture(): DashboardSnapshot {
  const status = computeFleetStatus(
    Array.from({ length: 9 }, (_, i) => ({
      owner: i === 0 ? "one" : "two",
      repo: i <= 1 ? "common" : `unit-${i}`,
      observedAt,
      openReadyIssues: i,
      prs:
        i <= 1
          ? [
              {
                number: 17,
                headSha: String(i).repeat(40),
                baseRef: "main",
                state: "OPEN" as const,
                isDraft: false,
                mergeable: "MERGEABLE" as const,
                reviewDecision: "APPROVED" as const,
                checks: [
                  {
                    name: "CI Status",
                    kind: "check" as const,
                    state: i === 0 ? ("SUCCESS" as const) : ("FAILURE" as const),
                  },
                ],
                unresolvedThreads: [],
                hadPreviousPassingCi: false,
                ownerGatePending: false,
              },
            ]
          : [],
    })),
  );
  const bottlenecks = analyzeBottlenecks({
    observedAt,
    events: [
      {
        kind: "perf-check",
        repository: "one/common",
        workflow: "test-job",
        durationMs: 420000,
        budgetMs: 370000,
      },
    ],
  });
  return { status, bottlenecks, traces: queryTraces([], { observedAt }) };
}

function render(query = ""): string {
  return renderDashboardHtml(fixture(), { refreshIntervalSec: 60 }, new URLSearchParams(query));
}

function mainOf(html: string): string {
  return html.split("<main ")[1]?.split("</main>")[0] ?? "";
}

test("the landing and scoped views use scoped counts and links, including duplicate repository names and PR numbers", () => {
  const both = mainOf(render());
  assert.match(both, /1 actionable item across 9 repositories/u);
  assert.match(both, /one\/common/u);

  const health = mainOf(render("view=health-waste"));
  assert.match(health, /one\/common/u);
  assert.match(health, /two\/common/u);

  const one = mainOf(render("repo=one%2Fcommon"));
  assert.match(one, /Waiting on you[\s\S]*?<strong class="metric-value warn">1</u);
  assert.doesNotMatch(one, /two\/common/u);
  assert.match(one, /repo=one%2Fcommon/u);

  const pulls = mainOf(render("view=pulls&repo=two%2Fcommon&open=two%2Fcommon%2317"));
  assert.match(pulls, /Head commit/u);
  assert.match(pulls, /1{40}/u);
  assert.doesNotMatch(pulls, /0{40}|one\/common/u);
  assert.match(mainOf(render("repo=missing")), /Repository unavailable/u);
});

const LEGACY_VIEWS = [
  "overview",
  "bottlenecks",
  "pulls",
  "alerts",
  "slow",
  "main",
  "repositories",
  "configuration",
  "delivery",
  "targets",
  "activity",
  "metrics",
  "devex",
  "spend",
  "workflows",
  "limits",
  "models",
  "credentials",
  "diagnostics",
  "collection",
  "trace",
  "traces",
  "worktrees",
  "sources",
  "live",
];

test("all 4 Left-Rail hub links and legacy views render cleanly and retain preferences, search, and page bounds", () => {
  const prefs = "theme=dark&spacing=compact&accent=blue&signals=semantic";
  const html = render(prefs);
  assert.doesNotMatch(html, /http-equiv="refresh"/u);
  const nav = html.split("<nav ")[1]?.split("</nav>")[0] ?? "";
  const matches = [...nav.matchAll(/href="(\/(?:\?[^"]*)?)"/gu)];
  assert.ok(matches.length >= 4);
  const hubQueries = matches.map(([, link]) => link?.split("?")[1]?.replaceAll("&amp;", "&") ?? "");
  const legacyQueries = LEGACY_VIEWS.map((view) => `view=${view}&${prefs}`);
  for (const query of [...hubQueries, ...legacyQueries]) {
    const page = render(query);
    assert.match(
      page,
      /data-theme="dark" data-accent="cyan" data-signals="semantic" data-density="compact"/u,
      query,
    );
    assert.doesNotMatch(page, /http-equiv="refresh"|<script\b|\bundefined\b|\bNaN\b/iu, query);
  }
  assert.match(mainOf(render("view=repositories&size=12&page=200")), /1[\u2013-]9 of 9/u);
  assert.match(
    mainOf(render("view=repositories&filter=Open+PRs&q=one%2Fcommon")),
    /1[\u2013-]1 of 1/u,
  );
  assert.match(mainOf(render("view=repositories&q=missing")), /No matching records/u);
  const input = render("view=repositories&accent=bad&size=9999&q=%22%3E%3Cscript%3E");
  assert.match(input, /data-accent="emerald"/u);
  assert.match(input, /&quot;&gt;&lt;script&gt;/u);
  assert.doesNotMatch(input, /<script/iu);
  assert.match(render("view=constructor"), /Needs You/u);
});

test("semantic status signals are default and monochrome mode can be selected independently", () => {
  const normal = render("view=configuration&accent=cyan");
  assert.match(normal, /data-accent="cyan" data-signals="semantic"/u);
  assert.match(normal, /data-pref-key="signals" data-pref-value="semantic" aria-pressed="true"/u);

  const mono = render("view=repositories&accent=cyan&signals=monochrome");
  assert.match(mono, /data-accent="cyan" data-signals="monochrome"/u);
  assert.match(mono, /data-pref-key="signals" data-pref-value="monochrome" aria-pressed="true"/u);
  assert.match(render("signals=palette"), /data-signals="monochrome"/u);
  assert.match(render("signals=other"), /data-signals="semantic"/u);
});

test("budget overrides stay attached to jobs and missing detail does not erase breaches", async () => {
  const sample = fixture();
  assert.match(mainOf(render("view=slow")), /50\.0s/u);
  const missing = { ...sample.bottlenecks, bottlenecks: [] };
  const server = await startDashboardServer({
    getSnapshot: () => ({ ...sample, bottlenecks: missing }),
  });
  try {
    const report = await (await fetch(`${server.url}/report`)).text();
    assert.match(report, /1 breach · job details unavailable/u);
    assert.doesNotMatch(report, /0 offenders/u);
  } finally {
    await server.close();
  }
});

test("filtered requests cannot replace the default page, cache follows updates, and SSE emits snapshot.updated", async () => {
  const data = fixture();
  const errors = [
    { repository: "one/common", message: "first" },
    { repository: "two/common", message: "prior" },
  ];
  let snapshot: DashboardSnapshot = {
    ...data,
    history: [],
    collector: { discoveryMode: "configured", errors, cycleCount: 1 },
  };
  const server = await startDashboardServer({ getSnapshot: () => snapshot });
  const sseAbort = new AbortController();
  try {
    const get = async (routePath: string): Promise<string> =>
      (await fetch(server.url + routePath)).text();
    assert.match(await get("/?view=alerts&accent=blue"), /data-accent="cyan"/u);
    assert.match(await get("/?view=workflows"), /Spend &amp; waste/iu);
    const base = await get("/");
    assert.match(base, /data-accent="emerald"/u);
    assert.match(base, /Needs You/u);
    assert.match(await get("/index.html?view=repositories&repo=two%2Fcommon"), /two\/common/u);
    assert.equal(await get("/"), base);
    assert.match(await get("/api/state"), /prior/u);

    const sseRes = await fetch(`${server.url}/api/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body?.getReader();
    assert.ok(reader);

    snapshot = {
      ...snapshot,
      collector: {
        discoveryMode: "configured",
        cycleCount: 2,
        errors: errors.map((e, i) => (i ? { ...e, message: "updated" } : e)),
      },
    };
    assert.match(await get("/api/state"), /updated/u);

    const sseChunk = await readChunksUntil(
      reader,
      (buf) => buf.includes("event: snapshot.updated"),
      SSE_TIMEOUT_MS,
    );
    assert.match(sseChunk, /event: snapshot\.updated/u);
    assert.match(sseChunk, /"cycleCount":2/u);

    snapshot = { ...snapshot, history: [data.bottlenecks.kpiRollup] };
    const api = JSON.parse(await get("/api/state?repo=two%2Fcommon")) as {
      readonly snapshot: {
        readonly history: readonly unknown[];
        readonly status: { readonly repositories: readonly unknown[] };
      };
    };
    assert.equal(api.snapshot.history.length, 1);
    assert.equal(api.snapshot.status.repositories.length, 9);
  } finally {
    sseAbort.abort();
    await server.close();
  }
});

test("coverage gaps survive normalization, remain inspectable and prevent a false zero", async () => {
  const sample = fixture();
  const status = computeFleetStatus([
    {
      owner: "one",
      repo: "common",
      observedAt,
      prs: [],
      gaps: [{ source: "Issues", reason: "Issue fields unavailable" }],
      defaultLimit: true,
    },
  ]);
  const collector = {
    discoveryMode: "configured" as const,
    errors: [],
    cycleCount: 1,
    startedAt: observedAt,
    completedAt: observedAt,
    durationsMs: { Total: 802 },
    historyLimits: [{ repository: "one/common", message: "Workflows · 50 recent runs" }],
  };
  const snapshot: DashboardSnapshot = { ...sample, status, collector };
  const server = await startDashboardServer({ getSnapshot: () => snapshot });
  try {
    const page = await (await fetch(`${server.url}/?view=health-waste&repo=one%2Fcommon`)).text();
    assert.match(page, /Inspect collection/u);
    assert.match(page, /Unknown/u);

    const json = (await (await fetch(`${server.url}/api/state`)).json()) as {
      readonly snapshot: {
        readonly collector: { readonly durationsMs: { readonly Total: number } };
        readonly status: {
          readonly repositories: readonly {
            readonly gaps?: readonly { readonly source: string }[];
          }[];
        };
      };
      readonly dodScorecard: {
        readonly items: readonly { readonly id: string; readonly status: string }[];
      };
    };
    assert.equal(json.snapshot.collector.durationsMs.Total, 802);
    assert.equal(json.snapshot.status.repositories[0]?.gaps?.[0]?.source, "Issues");
    assert.equal(json.dodScorecard.items.find((i) => i.id === "issue-burndown")?.status, "pending");

    const collectionHtml = await (
      await fetch(`${server.url}/?view=collection&filter=Incomplete`)
    ).text();
    assert.match(collectionHtml, /Issue fields unavailable/u);
    assert.doesNotMatch(page, /Automation Monitor|Work enabled/u);

    const manyIncomplete = renderDashboardHtml({
      ...snapshot,
      collector: {
        ...collector,
        errors: [
          { repository: "org/a", message: "err" },
          { repository: "org/b", message: "err" },
          { repository: "org/c", message: "err" },
        ],
      },
    });
    assert.match(manyIncomplete, /\+2 more/u);
  } finally {
    await server.close();
  }
});

test("startDashboardServer proactively pushes snapshot.updated over SSE without any HTTP GET request", async () => {
  const data = fixture();
  let snapshot: DashboardSnapshot = {
    ...data,
    collector: { discoveryMode: "configured", errors: [], cycleCount: 1 },
  };
  const server = await startDashboardServer({
    getSnapshot: () => snapshot,
    snapshotWatchIntervalMs: 25,
    heartbeatIntervalMs: 0,
  });
  const sseAbort = new AbortController();
  try {
    const sseRes = await fetch(`${server.url}/api/events`, { signal: sseAbort.signal });
    assert.equal(sseRes.status, 200);
    const reader = sseRes.body?.getReader();
    assert.ok(reader);

    await readChunksUntil(reader, (buf) => buf.length > 0, SSE_TIMEOUT_MS);

    snapshot = {
      ...snapshot,
      collector: { discoveryMode: "configured", errors: [], cycleCount: 2 },
    };

    const sseChunk = await readChunksUntil(
      reader,
      (buf) => buf.includes("event: snapshot.updated"),
      SSE_TIMEOUT_MS,
    );
    assert.match(sseChunk, /event: snapshot\.updated/u);
    assert.match(sseChunk, /"cycleCount":2/u);
  } finally {
    sseAbort.abort();
    await server.close();
  }
});

test("Delivery, Spend, Live, and Diagnostics hubs eliminate duplication, enforce zero inline styles, and render micro-viz", () => {
  const targetsMain = mainOf(render("view=delivery&tab=targets"));
  assert.match(targetsMain, /data-section="dod-scorecard"/u);
  assert.match(targetsMain, /<nav class="tabs" aria-label="Section views">/u);
  assert.match(targetsMain, /aria-current="page"/u);
  assert.match(targetsMain, /<time datetime="/u);
  assert.doesNotMatch(targetsMain, /\sstyle="/iu);

  const activityMain = mainOf(render("view=delivery&tab=activity"));
  assert.doesNotMatch(activityMain, /data-section="dod-scorecard"/u);
  assert.match(activityMain, /Pipeline volume/u);
  assert.match(activityMain, /class="stage-grid"/u);
  assert.doesNotMatch(activityMain, /\sstyle="/iu);

  const metricsMain = mainOf(render("view=delivery&tab=metrics"));
  assert.doesNotMatch(metricsMain, /data-section="dod-scorecard"/u);
  assert.match(metricsMain, /class="kpi-grid"/u);
  assert.doesNotMatch(metricsMain, /KPI metrics/u);
  assert.doesNotMatch(metricsMain, /\sstyle="/iu);

  const spendMain = mainOf(render("view=spend"));
  assert.match(spendMain, /Spend split by category/u);
  assert.match(spendMain, /Metered vs OAuth Subscription/u);
  assert.match(spendMain, /Cache read/u);
  assert.match(spendMain, /Cache write/u);
  assert.doesNotMatch(spendMain, /\bCacheCreate\b|\bCacheRead\b|\sstyle="/iu);

  const liveReadOnlyMain = mainOf(
    renderDashboardHtml(fixture(), {}, new URLSearchParams("view=live"), {
      liveConsole: true,
      hilEnabled: false,
    }),
  );
  assert.match(liveReadOnlyMain, /data-hil-readonly="true"/u);
  assert.doesNotMatch(liveReadOnlyMain, /id="hil-dispatch-form"|\sstyle="/iu);

  const liveMain = mainOf(
    renderDashboardHtml(fixture(), {}, new URLSearchParams("view=live"), {
      liveConsole: true,
      hilEnabled: true,
    }),
  );
  assert.match(liveMain, /id="live-outcome-strip"/u);
  assert.match(liveMain, /role="switch"/u);
  assert.match(liveMain, /id="live-events-list"[^>]*aria-busy="false"/u);
  assert.match(liveMain, /aria-describedby="hil-dispatch-hint"/u);
  assert.match(liveMain, /aria-describedby="hil-signal-hint"/u);
  const actionSelect = /id="hil-signal-action"[^>]*>(.*?)<\/select>/u.exec(liveMain)?.[1] ?? "";
  assert.deepEqual(
    [...actionSelect.matchAll(/value="([^"]*)"/gu)].map(([, value]) => value),
    ["add-label", "remove-label"],
  );
  assert.doesNotMatch(liveMain, /set-field|hil-signal-field|hil-signal-value/u);
  assert.doesNotMatch(liveMain, /\sstyle="/iu);

  const diagMain = mainOf(render("view=diagnostics&tab=collection"));
  assert.match(diagMain, /Collection timing/u);
  assert.match(diagMain, /GitHub API headroom/u);
  assert.match(diagMain, /badge-info/u);
  assert.doesNotMatch(diagMain, /<h3\b/u);
  assert.doesNotMatch(diagMain, /\sstyle="/iu);

  const richSnap: DashboardSnapshot = {
    ...fixture(),
    traces: queryTraces(
      [
        {
          kind: "lane-outcome",
          traceId: "a".repeat(32),
          spanId: "b".repeat(16),
          lane: "work-implementation",
          stage: "work",
          outcome: "success",
          durationMs: 12_500,
          recordedAt: observedAt,
        },
      ],
      { observedAt },
    ),
    worktrees: {
      schemaVersion: 1,
      observedAt,
      readOnly: true,
      totalWorktrees: 1,
      dirtyCount: 1,
      staleCount: 0,
      lockedCount: 0,
      entries: [
        {
          path: "/tmp/wt/one-common-fix",
          branch: "feat/fix",
          headSha: "abcdef0123456789",
          dirty: true,
          stale: false,
          locked: false,
          prunable: false,
          detached: false,
          reasons: ["uncommitted changes"],
        },
      ],
    },
  };
  const tracesMain = mainOf(
    renderDashboardHtml(richSnap, {}, new URLSearchParams("view=diagnostics&tab=traces")),
  );
  assert.match(tracesMain, /<time datetime="/u);
  assert.match(tracesMain, /class="micro-viz prop-bar"/u);
  assert.doesNotMatch(tracesMain, /\sstyle="/iu);

  const wtMain = mainOf(
    renderDashboardHtml(richSnap, {}, new URLSearchParams("view=diagnostics&tab=worktrees")),
  );
  assert.match(wtMain, /badge-danger">Dirty<\/span>/u);
  assert.doesNotMatch(wtMain, /\sstyle="/iu);
});
