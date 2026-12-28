import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { verifyLiveMonitor } from "../scripts/verify-live.ts";
import { runCli } from "./cli.ts";
import { resolveRemoteIngressOptions } from "./cli-remote-ingress.ts";
import { errorMessage } from "./shared/guards.ts";
import { analyzeBottlenecks } from "./slices/bottlenecks/index.ts";
import { loadMonitorConfig } from "./slices/daemon/index.ts";
import { computeFleetStatus } from "./slices/status/index.ts";
import { queryTraces } from "./slices/trace/index.ts";
import { resolveAllowedMethods, startDashboardServer } from "./slices/web-ui/index.ts";
import { parseSettingsForm } from "./slices/web-ui/settings-route.ts";

const PKG_ROOT = path.resolve(import.meta.dirname, "..");

test("loadMonitorConfig reports broken JSON without quoting the file, and names a path it cannot read", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-broken-config-"));
  const thrownBy = (configPath: string): string => {
    try {
      loadMonitorConfig(configPath);
    } catch (error) {
      return errorMessage(error);
    }
    return "";
  };
  try {
    const file = path.join(dir, "monitor.json");
    const pastedKey = "zq81-unknown-key-format";
    for (const [rawText, place] of [
      [`{\n  "org": ${pastedKey}\n}`, ""],
      [`{\n  "org": "${pastedKey}",\n}`, " at line 3 column 1"],
    ] as const) {
      writeFileSync(file, rawText, "utf8");
      const message = thrownBy(file);
      assert.ok(message.startsWith(`monitor config ${file} is not valid JSON${place}. `), message);
      assert.match(message, /Fix: .+ Not a fix: /u);
      assert.doesNotMatch(message, /zq81/u);
    }

    const unreadable = thrownBy(dir);
    assert.ok(unreadable.startsWith(`Cannot read monitor config ${dir}: EISDIR`), unreadable);
    assert.match(unreadable, /Fix: .+ Not a fix: /u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a broken --snapshot file is reported by path and position without quoting it", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-broken-snapshot-"));
  try {
    const file = path.join(dir, "snapshot.json");
    for (const [rawText, place] of [
      ["[zq81-pasted-value]", ""],
      ['{"repositories": ["zq81-pasted-value"],\n}', " at line 2 column 1"],
    ] as const) {
      writeFileSync(file, rawText, "utf8");
      await assert.rejects(runCli(["status", "--snapshot", file]), (error: unknown) => {
        const message = errorMessage(error);
        assert.ok(message.startsWith(`snapshot file ${file} is not valid JSON${place}. `), message);
        assert.match(message, /Fix: .+ Not a fix: /u);
        assert.doesNotMatch(message, /zq81/u);
        return true;
      });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function reportOf(...argv: readonly string[]): Promise<string> {
  try {
    await runCli(argv);
  } catch (error) {
    return errorMessage(error);
  }
  return "";
}

test("a file option that cannot be used is reported by path with a fix, without quoting the file", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-unusable-file-"));
  try {
    const file = path.join(dir, "given.json");
    const snapshot = { owner: "acme", repo: "web", prs: [] };
    const pr = { number: 1, headSha: "abc" };
    for (const [command, option, rawText, start] of [
      ["status", "--snapshot", null, `Cannot read snapshot file ${dir}: EISDIR`],
      ["dashboard", "--input", null, `Cannot read input file ${dir}: EISDIR`],
      ["trace", "--telemetry", null, `Cannot read telemetry file ${dir}: EISDIR`],
      ["status", "--snapshot", "[null]", `snapshot file ${file} has no repository snapshot at [0]`],
      [
        "status",
        "--snapshot",
        JSON.stringify({ repositories: [snapshot, { ...snapshot, prs: "zq81" }] }),
        `snapshot file ${file} has no repository snapshot at [1]`,
      ],
      ["status", "--snapshot", '"zq81"', `snapshot file ${file} has no list of repository`],
      [
        "dashboard",
        "--input",
        JSON.stringify([snapshot, null]),
        `input file ${file} has no repository snapshot at [1]`,
      ],
      [
        "dashboard",
        "--input",
        '{"repositories": [null]}',
        `input file ${file} has no repository snapshot at [0]`,
      ],
      [
        "dashboard",
        "--input",
        "[null]",
        `input file ${file} has no repository snapshot, KPI rollup or telemetry record at [0]`,
      ],
      [
        "dashboard",
        "--input",
        JSON.stringify([null, snapshot]),
        `input file ${file} has no repository snapshot at [0]`,
      ],
      ["dashboard", "--input", '"zq81"', `input file ${file} holds no known dashboard input`],
      [
        "status",
        "--snapshot",
        JSON.stringify([snapshot, { ...snapshot, prs: [pr, { number: "zq81" }] }]),
        `snapshot file ${file} has an unusable pull request at [1].prs[1]`,
      ],
      [
        "dashboard",
        "--input",
        JSON.stringify([{ ...snapshot, prs: [null, null] }]),
        `input file ${file} has an unusable pull request at [0].prs[0]`,
      ],
      [
        "status",
        "--snapshot",
        JSON.stringify([
          { ...snapshot, prs: [{ number: 1, unresolvedThreads: [], ownerGatePending: false }] },
        ]),
        `snapshot file ${file} has an unusable pull request at [0].prs[0]`,
      ],
      ["dashboard", "--input", '\n{"a": zq81}', `input file ${file} is not valid JSON`],
      [
        "dashboard",
        "--input",
        '\n{"a": "zq81",\n}',
        `input file ${file} is not valid JSON at line 3 column 1`,
      ],
      [
        "dashboard",
        "--input",
        '\n{"kind": "x"}\n{"a": zq81}',
        `input file ${file} is not valid JSON at line 3`,
      ],
      [
        "dashboard",
        "--input",
        '{"kind": "x"}\nnull\n',
        `input file ${file} has no JSON object at line 2`,
      ],
      ["trace", "--telemetry", '"zq81"\n', `telemetry file ${file} has no JSON object at line 1`],
      [
        "trace",
        "--telemetry",
        '{"kind": "x"}\n\n{"a": zq81}\n',
        `telemetry file ${file} is not valid JSON at line 3`,
      ],
    ] as const) {
      if (rawText !== null) writeFileSync(file, rawText, "utf8");
      const message = await reportOf(command, option, rawText === null ? dir : file);
      assert.ok(message.startsWith(start), message);
      assert.match(message, /\. Fix: .+\. Not a fix: /u);
      assert.doesNotMatch(message, /zq81/u);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a --telemetry file that does not exist is reported with a fix", async () => {
  const missing = path.join(import.meta.dirname, "no-such-telemetry.jsonl");
  for (const command of ["trace", "bottlenecks", "dashboard"]) {
    const message = await reportOf(command, "--telemetry", missing);
    assert.ok(message.startsWith(`Cannot read telemetry file ${missing}: ENOENT`), message);
    assert.match(message, /\. Fix: pass --telemetry .+\. Not a fix: /u);
  }
});

test("an empty --snapshot, --telemetry or --config path is refused with a fix", async () => {
  for (const [command, option] of [
    ["status", "--snapshot"],
    ["bottlenecks", "--snapshot"],
    ["dashboard", "--snapshot"],
    ["trace", "--telemetry"],
    ["bottlenecks", "--telemetry"],
    ["dashboard", "--telemetry"],
    ["serve", "--telemetry"],
    ["status", "--config"],
  ] as const) {
    for (const empty of ["", " "]) {
      const message = await reportOf(command, option, empty);
      assert.ok(message.startsWith(`The path given to ${option} must not be empty.`), message);
      assert.match(message, /\. Fix: .+\. Not a fix: /u);
    }
  }
});

test("a --snapshot file may list several pull requests in the form that GitHub returns", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-raw-prs-"));
  try {
    const file = path.join(dir, "snapshot.json");
    const prs = [
      { number: 7, headRefOid: "abc", draft: true },
      { number: 8, headRefOid: "def", mergeable: "MERGEABLE" },
    ];
    writeFileSync(file, JSON.stringify([{ owner: "acme", repo: "web", prs }]), "utf8");
    const { stdout } = await runCli(["status", "--snapshot", file, "--json"]);
    assert.deepEqual(JSON.parse(stdout).repositories[0].draftPrNumbers, [7]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("--version loads neither a slice nor the subcommand modules", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-version-modules-"));
  try {
    const child = spawnSync(
      process.execPath,
      [path.join(PKG_ROOT, "bin", "automation-console.mjs"), "--version"],
      { encoding: "utf8", env: { ...process.env, NODE_V8_COVERAGE: dir } },
    );
    assert.equal(child.status, 0, child.stderr);
    const loaded = readdirSync(dir).flatMap((name) => {
      const report = JSON.parse(readFileSync(path.join(dir, name), "utf8")) as {
        readonly result: readonly { readonly url: string }[];
      };
      return report.result.map(({ url }) => url);
    });
    assert.ok(loaded.some((url) => url.endsWith("/src/cli-process.ts")));
    assert.deepEqual(
      loaded.filter((url) => /\/src\/(?:slices\/|cli\.ts$)/u.test(url)),
      [],
      "Fix: import what the CLI start needs from src/shared, or load it with await import(). Not a fix: allowing the module here",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DX-01: loadMonitorConfig and --stale-days fail fast on missing files, unknown keys, and invalid values", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-dx01-"));
  try {
    const missingPath = path.join(dir, "missing.json");
    assert.throws(
      () => loadMonitorConfig(missingPath),
      /^RangeError: Cannot read monitor config .+missing\.json: ENOENT.+ Fix: .+ Not a fix: /u,
    );
    assert.throws(() => loadMonitorConfig(""), /must not be empty/u);

    const writeCfg = (name: string, obj: unknown): string => {
      const file = path.join(dir, name);
      writeFileSync(file, JSON.stringify(obj), "utf8");
      return file;
    };

    const validPath = writeCfg("valid.json", {
      org: "acme",
      registryRepo: "org-standards",
      pollIntervalMs: 30_000,
      enabled: true,
      budgetReserve: 1500,
      since: "2026-12-01T00:00:00Z",
      repositories: [{ owner: "acme", repo: "api", maxConcurrent: 4 }],
    });
    assert.throws(
      () => loadMonitorConfig(writeCfg("one-repo.json", { repositories: { owner: "acme" } })),
      /"repositories" in monitor config .+one-repo\.json must be an array\. Fix: .+ Not a fix: /u,
    );
    assert.throws(
      () => loadMonitorConfig(writeCfg("list.json", [])),
      /list\.json is not a JSON object\. Fix: .+ Not a fix: /u,
    );
    const valid = loadMonitorConfig(validPath);
    assert.equal(valid.org, "acme");
    assert.equal(valid.registryRepo, "org-standards");
    assert.equal(valid.repositories.length, 1);

    assert.throws(
      () => loadMonitorConfig(writeCfg("unknown.json", { orgName: "acme" })),
      /Unknown key "orgName"/u,
    );
    assert.throws(
      () => loadMonitorConfig(writeCfg("bad-poll.json", { pollIntervalMs: 500 })),
      /pollIntervalMs/u,
    );
    assert.throws(
      () => loadMonitorConfig(writeCfg("bad-enabled.json", { enabled: "yes" })),
      /enabled/u,
    );
    assert.throws(
      () => loadMonitorConfig(writeCfg("bad-reserve.json", { budgetReserve: -1 })),
      /budgetReserve/u,
    );
    assert.throws(
      () => loadMonitorConfig(writeCfg("bad-repo.json", { repositories: [{ owner: "acme" }] })),
      /repositories\[0\]/u,
    );
    assert.throws(
      () =>
        loadMonitorConfig(
          writeCfg("bad-config-path.json", {
            repositories: [
              { owner: "acme", repo: "api" },
              { owner: "acme", repo: "web", configPath: "" },
            ],
          }),
        ),
      /"repositories\[1\]\.configPath" must be a non-empty string/u,
    );

    await assert.rejects(
      () => runCli(["dashboard", "--config", missingPath]),
      /Cannot read monitor config .+ENOENT/u,
    );
    for (const bad of ["notanumber", "0", "-5", "3.5"]) {
      await assert.rejects(() => runCli(["worktree-audit", `--stale-days=${bad}`]), RangeError);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("DX-02: serve validates loopback --host before starting any daemon cycle", async () => {
  let fetchCalls = 0;
  const logs: string[] = [];
  await assert.rejects(
    () =>
      runCli(["serve", "--host", "0.0.0.0", "--org", "acme"], {
        token: null,
        log: (line) => logs.push(line),
        fetchImpl: async () => {
          fetchCalls += 1;
          return Response.json([]);
        },
      }),
    /must bind strictly to 127\.0\.0\.1 or ::1/u,
  );
  assert.equal(fetchCalls, 0);
  assert.equal(logs.length, 0);
});

test("DX-03: dashboard --serve --demo boots offline preview passing verifyLiveMonitor with Pending: 0", async () => {
  const res = await runCli(["dashboard", "--serve", "--demo", "--port", "0", "--json"]);
  try {
    assert.equal(res.exitCode, 0);
    const meta = JSON.parse(res.stdout) as {
      readonly kind: string;
      readonly demo: boolean;
      readonly url: string;
    };
    assert.equal(meta.kind, "dashboard-serve");
    assert.equal(meta.demo, true);
    const report = await verifyLiveMonitor({ url: meta.url, maxLatencyMs: 5000 });
    assert.equal(
      report.ok,
      true,
      `verifyLiveMonitor failed on --demo: ${JSON.stringify(report.checks)}`,
    );
    assert.equal(report.summary.passed, 18);

    const state = (await (await fetch(`${meta.url}/api/state`)).json()) as {
      readonly schemaVersion: number;
      readonly dodScorecard: {
        readonly totalCount: number;
        readonly passedCount: number;
        readonly failedCount: number;
        readonly pendingCount: number;
      };
    };
    assert.equal(state.schemaVersion, 1);
    assert.equal(state.dodScorecard.totalCount, 6);
    assert.equal(state.dodScorecard.passedCount, 4);
    assert.equal(state.dodScorecard.failedCount, 2);
    assert.equal(state.dodScorecard.pendingCount, 0);

    const runs = (await (await fetch(`${meta.url}/api/runs`)).json()) as {
      readonly runs: readonly { readonly runId: string }[];
    };
    assert.ok(runs.runs.some((r) => r.runId === "demo-run-101"));

    const txRes = await fetch(`${meta.url}/api/runs/demo-run-101/transcript`);
    assert.equal(txRes.status, 200);
    const txPayload = (await txRes.json()) as { readonly transcript: readonly unknown[] };
    assert.equal(txPayload.transcript.length, 10);

    const resultRes = await fetch(`${meta.url}/api/runs/demo-run-101/result`);
    assert.equal(resultRes.status, 200);

    const sess = (await (await fetch(`${meta.url}/api/session`)).json()) as {
      readonly capabilities: { readonly dispatch: boolean; readonly signal: boolean };
    };
    assert.equal(sess.capabilities.dispatch, false);
    assert.equal(sess.capabilities.signal, false);

    const wt = (await (await fetch(`${meta.url}/api/worktrees`)).json()) as {
      readonly schemaVersion: number;
      readonly available: boolean;
      readonly totalWorktrees: number;
    };
    assert.equal(wt.schemaVersion, 1);
    assert.equal(wt.available, true);
    assert.equal(wt.totalWorktrees, 4);
  } finally {
    await res.close?.();
  }
});

test("DX-04: CLI provides per-command --help, rejects unknown command --help, and validates command-scoped flags", async () => {
  const rootHelp = await runCli(["--help"]);
  assert.equal(rootHelp.exitCode, 0);
  assert.match(rootHelp.stdout, /<command> --help/u);
  assert.doesNotMatch(rootHelp.stdout, /Master Plan/u);

  const dashHelp = await runCli(["dashboard", "--help"]);
  assert.equal(dashHelp.exitCode, 0);
  assert.match(dashHelp.stdout, /Usage: automation-console dashboard/u);
  assert.match(dashHelp.stdout, /--demo/u);
  assert.match(dashHelp.stdout, /--perf-budget-ms/u);
  assert.doesNotMatch(dashHelp.stdout, /--bind\b/u);

  const bottlenecksHelp = await runCli(["bottlenecks", "--help"]);
  assert.equal(bottlenecksHelp.exitCode, 0);
  assert.match(bottlenecksHelp.stdout, /--perf-budget-ms/u);
  assert.doesNotMatch(bottlenecksHelp.stdout, /--hil-repo/u);

  const unknownHelp = await runCli(["nonexistent", "--help"]);
  assert.equal(unknownHelp.exitCode, 2);
  assert.match(unknownHelp.stderr, /Unknown command: nonexistent/u);

  await assert.rejects(
    () => runCli(["status", "--theme", "dark"]),
    /Option "--theme" is not supported by "status"/u,
  );
  await assert.rejects(
    () => runCli(["worktree-audit", "--trace-id", "deadbeef"]),
    /Option "--trace-id" is not supported by "worktree-audit"/u,
  );
});

test("the --config help lists exactly the keys that the monitor config accepts", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-config-keys-"));
  try {
    const file = path.join(dir, "monitor.json");
    writeFileSync(file, '{"bogus": 1}', "utf8");
    let message = "";
    try {
      loadMonitorConfig(file);
    } catch (error) {
      message = errorMessage(error);
    }
    const accepted = /\(allowed: ([^)]+)\)/u.exec(message)?.[1]?.split(", ") ?? [];
    assert.ok(accepted.length > 0, message);

    const help = (await runCli(["serve", "--help"])).stdout;
    const listed = /Keys: ([\s\S]*?)\.\n/u.exec(help)?.[1] ?? "";
    const keys = listed.split(",").map((key) => key.trim().split(" ")[0]);
    assert.deepEqual(keys.sort(), accepted.sort());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const NAMES_SET_BY_SYSTEM = ["NODE_TEST_CONTEXT", "PATH"];

const SWITCHES_PARSED_BUT_UNUSED = [
  "AUTOMATION_CONSOLE_ANTIGRAVITY_ENABLED",
  "AUTOMATION_CONSOLE_BATCH_HIL_ENABLED",
  "AUTOMATION_CONSOLE_TTYD_SIDECAR_ENABLED",
  "AUTOMATION_CONSOLE_WT_HANDOFF_ENABLED",
];

const NAMES_ONLY_STRIPPED_FROM_SESSIONS = [
  "AUTOMATION_CONSOLE_CSRF_TOKEN",
  "AUTOMATION_CONSOLE_OTLP_TOKEN",
  "AUTOMATION_CONSOLE_TOKEN",
];

function envNamesReadBySource(): Set<string> {
  const names = new Set<string>();
  const helpFiles = new Set(["cli-help-text.ts", "cli-commands.ts"]);
  for (const file of readdirSync(path.join(PKG_ROOT, "src"), { recursive: true }).map(String)) {
    if (!file.endsWith(".ts") || file.endsWith(".test.ts") || helpFiles.has(file)) continue;
    const source = readFileSync(path.join(PKG_ROOT, "src", file), "utf8");
    for (const [, literal, property] of source.matchAll(
      /"(AUTOMATION_CONSOLE_[A-Z_]*[A-Z])"|\benv\)?\??\.([A-Z][A-Z0-9_]+)\b/gu,
    )) {
      names.add(literal ?? property ?? "");
    }
  }
  const recordingEnv = new Proxy<Record<string, string | undefined>>(
    {},
    {
      get: (_target, name) => {
        names.add(String(name));
        return String(name).endsWith("_PORT") ? "8776" : undefined;
      },
    },
  );
  resolveRemoteIngressOptions({}, recordingEnv);
  return names;
}

test("the help lists exactly the environment variables that the code reads", async () => {
  const read = envNamesReadBySource();
  for (const name of [
    ...NAMES_SET_BY_SYSTEM,
    ...SWITCHES_PARSED_BUT_UNUSED,
    ...NAMES_ONLY_STRIPPED_FROM_SESSIONS,
  ]) {
    assert.ok(read.delete(name), `The source no longer names ${name}: remove the exception`);
  }
  const help = (await runCli(["serve", "--help"])).stdout;
  const environment = help.slice(help.indexOf("\nEnvironment ("));
  const listed = new Set(environment.match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/gu));
  assert.deepEqual(listed, read);
});

test("DX-07: unrecognized --input JSON object fails fast and parseSettingsForm emits discriminated unions", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-dx07-"));
  try {
    const badPath = path.join(dir, "bogus.json");
    writeFileSync(badPath, JSON.stringify({ hello: "world" }), "utf8");
    await assert.rejects(
      () => runCli(["dashboard", "--input", badPath]),
      /holds no known dashboard input/u,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  assert.deepEqual(parseSettingsForm("reset=1"), { kind: "reset" });
  assert.deepEqual(parseSettingsForm("enabled=off"), { kind: "patch", enabled: false });
  assert.deepEqual(parseSettingsForm("interval=120"), { kind: "patch", pollIntervalMs: 120_000 });
  assert.deepEqual(parseSettingsForm("enabled=on&interval=60"), {
    kind: "patch",
    enabled: true,
    pollIntervalMs: 60_000,
  });
});

test("offline bottlenecks names the repositories with incomplete main-branch coverage", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-incomplete-"));
  try {
    const telemetryPath = path.join(dir, "telemetry.jsonl");
    writeFileSync(
      telemetryPath,
      `${JSON.stringify({
        kind: "main-branch-ci-coverage",
        repository: "acme/api",
        branch: "main",
        complete: false,
        recordedAt: "2026-12-05T11:00:00Z",
      })}\n`,
      "utf8",
    );
    const result = await runCli(["bottlenecks", "--telemetry", telemetryPath, "--json"], {
      observedAt: "2026-12-05T12:00:00Z",
    });
    const report = JSON.parse(result.stdout) as { readonly mainRedIncompleteRepos?: string[] };
    assert.deepEqual(report.mainRedIncompleteRepos, ["acme/api"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dashboard --input renders a snapshot file the same as --snapshot", async () => {
  const snapshotPath = path.join(PKG_ROOT, "fixtures", "demo-snapshot.json");
  const runtime = { observedAt: "2026-12-05T12:00:00Z" };
  const fromInput = await runCli(["dashboard", "--input", snapshotPath], runtime);
  const fromSnapshot = await runCli(["dashboard", "--snapshot", snapshotPath], runtime);
  assert.equal(fromInput.stdout, fromSnapshot.stdout);
});

test("a dashboard export hides a token the way the served report does", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-export-scrub-"));
  try {
    const token = "ghp_pastedbymistake";
    const inputPath = path.join(dir, "state.json");
    const outputPath = path.join(dir, "dashboard.html");
    const convention = { repository: "acme/api", configError: `found "${token}"` };
    writeFileSync(inputPath, JSON.stringify({ history: [], repoConventions: [convention] }));

    const printed = await runCli(["dashboard", "--input", inputPath]);
    await runCli(["dashboard", "--input", inputPath, "--output", outputPath]);
    for (const html of [printed.stdout, readFileSync(outputPath, "utf8")]) {
      assert.match(html, /found &quot;\[REDACTED\]&quot;/u);
      assert.doesNotMatch(html, new RegExp(token, "u"));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dashboard --input reads JSONL telemetry from a pipe", {
  skip: process.platform === "win32",
}, () => {
  const piped = spawnSync(
    "sh",
    ["-c", 'cat "$1" | "$2" "$3" dashboard --input /dev/stdin', "sh"].concat(
      path.join(PKG_ROOT, "fixtures", "demo-telemetry.jsonl"),
      process.execPath,
      path.join(PKG_ROOT, "bin", "automation-console.mjs"),
    ),
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  assert.equal(piped.status, 0, piped.stderr);
  assert.doesNotMatch(piped.stdout, /\b0 traces \/ 0 spans\b/u);
  assert.match(piped.stdout, /\b\d+ traces \/ \d+ spans\b/u);
});

test("dashboard --serve --input keeps the recent runs of the snapshot", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "ac-recent-runs-"));
  try {
    const inputPath = path.join(dir, "state.json");
    const run = { runId: "4242", stage: "work", repository: "acme/api", status: "failure" };
    writeFileSync(inputPath, JSON.stringify({ history: [], recentRuns: [run] }), "utf8");
    const served = await runCli(["dashboard", "--serve", "--input", inputPath, "--port", "0"]);
    try {
      const { url } = JSON.parse(served.stdout) as { readonly url: string };
      const state = (await (await fetch(`${url}/api/state`)).json()) as {
        readonly snapshot: { readonly recentRuns?: readonly { readonly runId: string }[] };
      };
      assert.deepEqual(
        state.snapshot.recentRuns?.map((r) => r.runId),
        ["4242"],
      );
    } finally {
      await served.close?.();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("trace --issue filters by the issue when --pr is empty", async () => {
  const telemetry = path.join(PKG_ROOT, "fixtures", "demo-telemetry.jsonl");
  const listEntities = async (args: readonly string[]) => {
    const result = await runCli(["trace", "--telemetry", telemetry, "--json", ...args]);
    const report = JSON.parse(result.stdout) as {
      readonly traces: readonly { readonly entityKind: string; readonly entityId: string }[];
    };
    return report.traces.map((t) => `${t.entityKind}:${t.entityId}`);
  };
  assert.deepEqual(await listEntities(["--pr", "", "--issue", "88"]), ["issue:88"]);
  assert.deepEqual(await listEntities(["--pr", "", "--issue", "89"]), []);
});

test("DX-08: web-ui emits structured HTTP errors, Allow header, stderr logs, and visible client catch diagnostics", async () => {
  const logs: string[] = [];
  const server = await startDashboardServer({
    log: (line) => logs.push(line),
    getSnapshot: () => ({
      status: computeFleetStatus([], { observedAt: "2026-12-20T12:00:00Z" }),
      bottlenecks: analyzeBottlenecks({ observedAt: "2026-12-20T12:00:00Z" }),
      traces: queryTraces([], { observedAt: "2026-12-20T12:00:00Z" }),
    }),
  });
  try {
    const postRoot = await fetch(`${server.url}/`, { method: "POST" });
    assert.equal(postRoot.status, 405);
    assert.equal(postRoot.headers.get("allow"), "GET, HEAD");
    const postRootBody = (await postRoot.json()) as {
      readonly schemaVersion: number;
      readonly code: string;
      readonly error: string;
      readonly requestId: string;
    };
    assert.equal(postRootBody.schemaVersion, 1);
    assert.equal(postRootBody.code, "METHOD_NOT_ALLOWED");
    assert.match(postRootBody.error, /supported: GET, HEAD/u);
    assert.ok(postRootBody.requestId.length >= 8);

    const postSettings = await fetch(`${server.url}/settings`, { method: "POST" });
    assert.equal(postSettings.status, 405);
    const postSettingsBody = (await postSettings.json()) as { readonly hint?: string };
    assert.match(postSettingsBody.hint ?? "", /live daemon/u);

    const missingRun = await fetch(`${server.url}/api/runs/demo-run-101`);
    assert.equal(missingRun.status, 404);
    const missingRunBody = (await missingRun.json()) as {
      readonly code: string;
      readonly requestId: string;
      readonly hint?: string;
    };
    assert.equal(missingRunBody.code, "NOT_FOUND");
    assert.ok(missingRunBody.requestId.length >= 8);
    assert.match(missingRunBody.hint ?? "", /\/api\/runs\/:id\/transcript/u);

    assert.ok(
      logs.some(
        (l) =>
          l.includes("automation-console: http v1") &&
          l.includes("status=405") &&
          l.includes(`request_id=${postRootBody.requestId}`),
      ),
    );
    assert.ok(
      logs.some(
        (l) =>
          l.includes("automation-console: http v1") &&
          l.includes("status=404") &&
          l.includes(`request_id=${missingRunBody.requestId}`),
      ),
    );
    const liveSseRes = await fetch(`${server.url}/app/live-sse.js`);
    assert.equal(liveSseRes.status, 200);
    const liveSseJs = await liveSseRes.text();
    assert.doesNotMatch(liveSseJs, /\.catch\(function \(\) \{\}\)/u);
    assert.match(liveSseJs, /live-error/u);
    assert.match(liveSseJs, /Retry/u);

    const hilRes = await fetch(`${server.url}/app/hil.js`);
    assert.equal(hilRes.status, 200);
    const hilJs = await hilRes.text();
    const hilValRes = await fetch(`${server.url}/app/hil-validation.js`);
    assert.equal(hilValRes.status, 200);
    const hilValJs = await hilValRes.text();
    const combinedHilJs = `${hilJs}\n${hilValJs}`;
    assert.doesNotMatch(combinedHilJs, /\.catch\(function \(\) \{\}\)/u);
    assert.match(combinedHilJs, /Session error/u);
    assert.match(combinedHilJs, /Retry/u);
  } finally {
    await server.close();
  }

  assert.equal(resolveAllowedMethods("/api/hil/dispatch", false), "POST");
  assert.equal(resolveAllowedMethods("/api/hil/signal", false), "POST");
  assert.equal(resolveAllowedMethods("/settings", true), "POST");
  assert.equal(resolveAllowedMethods("/settings", false), "GET, HEAD");
});
