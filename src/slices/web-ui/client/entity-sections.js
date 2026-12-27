import {
  buildDiffFilesPanel,
  collectEntityRunIds,
  hydrateEvidenceGallery,
  renderDecisionDock,
  renderSafeMarkdown,
} from "./entity-evidence.js";
import { apiJson, errMsg, mk, mkBtn } from "./terminal-workspace-helpers.js";

const PROTECTED_CHECK_RE =
  /\b(?:deploy|release|publish|prod(?:uction)?|terraform|apply|promote|cutover)\b/iu;
const AI_ADVISORY_CHECK_RE =
  /\b(?:spec-verify|code-review|security-review|advisory|ai-review|agent-review|llm)\b/iu;
const JOB_ID_URL_RE = /\/jobs?\/(\d{1,20})/u;
const RUN_ID_URL_RE = /\/actions\/runs\/(\d{1,20})/u;

/** @param {any} check */
function checkStatusText(check) {
  return String(check?.conclusion || check?.status || check?.state || "pending").toLowerCase();
}

/** @param {string} status */
function checkSeverityRank(status) {
  if (
    /^(?:failure|fail|error|timed_out|cancelled|stale|action_required|startup_failure)$/u.test(
      status,
    )
  ) {
    return 0;
  }
  if (/^(?:pending|in_progress|queued|waiting|requested|expected)$/u.test(status)) return 1;
  if (/^success$/u.test(status)) return 2;
  if (/^(?:skipped|neutral)$/u.test(status)) return 3;
  return 0;
}

/** @param {readonly any[]} checks */
export function sortChecksBySeverity(checks) {
  return [...checks].sort(
    (a, b) => checkSeverityRank(checkStatusText(a)) - checkSeverityRank(checkStatusText(b)),
  );
}

/** @param {any} check */
function extractCheckJobMeta(check) {
  const name = String(check?.name || check?.context || "Check");
  const url = String(check?.detailsUrl || check?.targetUrl || check?.html_url || "");
  const directId = Number(check?.databaseId ?? check?.id ?? 0);
  const urlJob = JOB_ID_URL_RE.exec(url)?.[1];
  const jobId =
    Number.isSafeInteger(directId) && directId > 0
      ? directId
      : urlJob
        ? Number.parseInt(urlJob, 10)
        : 0;
  const runIdRaw = RUN_ID_URL_RE.exec(url)?.[1];
  const runId = runIdRaw ? Number.parseInt(runIdRaw, 10) : undefined;
  const locked = PROTECTED_CHECK_RE.test(name) || PROTECTED_CHECK_RE.test(url);
  return { name, jobId, runId, locked };
}

/** @param {readonly any[]} labels */
export function syncInspectorLabelStrip(labels) {
  const strip = document.getElementById("inspector-label-strip");
  if (!strip) return;
  strip.replaceChildren();
  if (labels.length === 0) {
    strip.appendChild(mk("span", "muted", "No labels applied."));
    return;
  }
  for (const l of labels) {
    const name = typeof l === "string" ? l : String(l?.name ?? "");
    if (name) strip.appendChild(mk("span", "badge badge-neutral", name));
  }
}

/** @param {any} c @param {{ repo: string; csrf: string; notify: (msg: string, tone: string, opts?: any) => void }} ctx */
function buildPriorityCheckRow(c, ctx) {
  const status = checkStatusText(c);
  const rank = checkSeverityRank(status);
  const meta = extractCheckJobMeta(c);
  const row = mk("div", `check-fail-row${rank === 0 ? " is-danger" : ""}`);
  const left = mk("div", "stack-sm");
  const isAiAdvisory = AI_ADVISORY_CHECK_RE.test(meta.name);
  const provBadge = mk(
    "span",
    isAiAdvisory ? "badge badge-info" : "badge badge-neutral",
    isAiAdvisory ? "AI advisory" : "Deterministic",
  );
  const chips = mk("div", "flex-row");
  chips.append(mk("span", "meta-chip", status), provBadge);
  left.append(mk("strong", "", meta.name), chips);
  row.appendChild(left);
  if (meta.locked) {
    row.appendChild(mk("span", "check-lock-reason", "Locked: protected deploy/release check"));
    return row;
  }
  if (rank === 0 && meta.jobId > 0 && ctx.repo && ctx.csrf) {
    const rerunBtn = mkBtn("↻ Rerun", "btn btn-secondary btn-sm", () => {
      rerunBtn.disabled = true;
      void apiJson(
        "/api/hil/rerun-job",
        "POST",
        {
          repository: ctx.repo,
          jobId: meta.jobId,
          ...(meta.runId ? { runId: meta.runId } : {}),
          jobName: meta.name,
        },
        ctx.csrf,
      )
        .then(() => ctx.notify(`Queued rerun for "${meta.name}".`, "ok"))
        .catch((err) => ctx.notify(`Rerun failed: ${errMsg(err)}`, "danger"))
        .finally(() => {
          rerunBtn.disabled = false;
        });
    });
    row.appendChild(rerunBtn);
  }
  return row;
}

/** @param {any} c */
function buildPassedCheckRow(c) {
  const name = String(c.name || c.context || "Check");
  const isAi = AI_ADVISORY_CHECK_RE.test(name);
  const row = mk("div", "ac-check-row");
  const right = mk("div", "flex-row");
  right.append(
    mk("span", isAi ? "badge badge-info" : "meta-chip", isAi ? "AI advisory" : checkStatusText(c)),
  );
  if (isAi) right.appendChild(mk("span", "meta-chip", checkStatusText(c)));
  row.append(mk("span", "", name), right);
  return row;
}

/**
 * @param {readonly any[]} checks
 * @param {{ repo: string; csrf: string; notify: (msg: string, tone: string, opts?: any) => void }} ctx
 */
function buildChecksSection(checks, ctx) {
  const chkSec = mk("section", "insp-section");
  const sorted = sortChecksBySeverity(checks);
  const priority = sorted.filter(
    (c) => checkSeverityRank(checkStatusText(c)) < 2 || extractCheckJobMeta(c).locked,
  );
  const passing = sorted.filter((c) => !priority.includes(c));
  chkSec.appendChild(
    mk(
      "span",
      "insp-label",
      `Checks (${checks.length}) · ${priority.length} attention · ${passing.length} passed`,
    ),
  );
  if (priority.length > 0) {
    const failList = mk("div", "stack-sm");
    for (const c of priority.slice(0, 15)) failList.appendChild(buildPriorityCheckRow(c, ctx));
    chkSec.appendChild(failList);
  }
  if (passing.length > 0) {
    const det = mk("details", "calm-details");
    const sum = mk("summary", "");
    sum.append(mk("span", "", `Passed & skipped checks (${passing.length})`));
    det.appendChild(sum);
    const list = mk("div", "details-body stack-sm");
    for (const c of passing.slice(0, 30)) list.appendChild(buildPassedCheckRow(c));
    det.appendChild(list);
    chkSec.appendChild(det);
  }
  return chkSec;
}

/** @param {readonly any[]} activity */
function buildActivitySection(activity) {
  const actSec = mk("section", "insp-section");
  actSec.appendChild(mk("span", "insp-label", `Activity (${activity.length})`));
  if (activity.length === 0) {
    actSec.appendChild(mk("p", "muted", "No comments or reviews recorded yet."));
    return actSec;
  }
  const list = mk("div", "ac-activity-list");
  for (const item of activity.slice(-15)) {
    const card = mk("div", "ac-activity-item");
    const head = mk("div", "ac-activity-head");
    const who = item.state ? `@${item.author} · ${item.state}` : `@${item.author}`;
    const when = item.createdAt ? new Date(item.createdAt).toLocaleString() : "";
    head.append(mk("strong", "", who), mk("span", "", when));
    card.appendChild(head);
    if (item.body) card.appendChild(renderSafeMarkdown(item.body.slice(0, 1200)));
    list.appendChild(card);
  }
  actSec.appendChild(list);
  return actSec;
}

/** @param {ReadonlyArray<{ id: string; label: string; panel: HTMLElement }>} tabs */
function buildApgTabs(tabs) {
  const container = mk("div", "stack-sm");
  const tablist = mk("div", "review-tabs");
  tablist.setAttribute("role", "tablist");
  tablist.setAttribute("aria-label", "Focus review sections");

  /** @type {HTMLButtonElement[]} */
  const buttons = [];
  /** @param {number} idx */
  const activate = (idx) => {
    tabs.forEach((tab, i) => {
      const active = i === idx;
      const b = buttons[i];
      if (b) {
        b.setAttribute("aria-selected", String(active));
        b.tabIndex = active ? 0 : -1;
      }
      tab.panel.hidden = !active;
    });
  };

  tabs.forEach((t, i) => {
    const btn = mk("button", "review-tab", t.label);
    btn.type = "button";
    btn.id = `review-tab-${t.id}`;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(i === 0));
    btn.setAttribute("aria-controls", `review-panel-${t.id}`);
    btn.tabIndex = i === 0 ? 0 : -1;
    btn.addEventListener("click", () => activate(i));
    btn.addEventListener("keydown", (ev) => {
      let targetIdx = -1;
      if (ev.key === "ArrowRight") targetIdx = (i + 1) % tabs.length;
      else if (ev.key === "ArrowLeft") targetIdx = (i - 1 + tabs.length) % tabs.length;
      else if (ev.key === "Home") targetIdx = 0;
      else if (ev.key === "End") targetIdx = tabs.length - 1;
      if (targetIdx < 0) return;
      ev.preventDefault();
      activate(targetIdx);
      buttons[targetIdx]?.focus();
    });
    t.panel.id = `review-panel-${t.id}`;
    t.panel.className = "review-tabpanel";
    t.panel.setAttribute("role", "tabpanel");
    t.panel.setAttribute("aria-labelledby", btn.id);
    t.panel.hidden = i !== 0;
    buttons.push(btn);
    tablist.appendChild(btn);
  });
  container.appendChild(tablist);
  for (const t of tabs) container.appendChild(t.panel);
  return container;
}

/** @param {any} entity */
function buildEntityMetaRow(entity) {
  const metaRow = mk("div", "badge-strip");
  if (entity.state) metaRow.appendChild(mk("span", "badge badge-info", String(entity.state)));
  if (entity.author) metaRow.appendChild(mk("span", "meta-chip", `@${entity.author}`));
  if (entity.workStatus) metaRow.appendChild(mk("span", "badge badge-warn", entity.workStatus));
  return metaRow;
}

/** @param {any} entity */
function buildBriefPanel(entity) {
  const briefPanel = mk("div", "");
  if (typeof entity.body === "string" && entity.body.trim()) {
    const descSec = mk("section", "insp-section");
    descSec.append(mk("span", "insp-label", "Brief"), renderSafeMarkdown(entity.body.trim()));
    briefPanel.appendChild(descSec);
  }
  briefPanel.appendChild(
    buildActivitySection(Array.isArray(entity.activity) ? entity.activity : []),
  );
  return briefPanel;
}

/**
 * @param {HTMLElement} root
 * @param {any} entity
 * @param {{ csrf?: string; allowedRepositories?: readonly string[]; runId?: string; notify?: (msg: string, tone: string, opts?: any) => void }} [opts]
 */
export function renderLiveEntityContent(root, entity, opts = {}) {
  const sheetTitle = document.querySelector("#item-inspector-sheet .inspector-sheet-title");
  if (sheetTitle && entity.title) sheetTitle.textContent = entity.title;
  if (Array.isArray(entity.labels)) syncInspectorLabelStrip(entity.labels);

  const csrf = opts.csrf ?? "";
  const notify = opts.notify ?? (() => void 0);
  const repo = String(entity.repository || root.dataset.itemRepo || "");

  root.replaceChildren(buildEntityMetaRow(entity));
  const delegationHost = mk("div", "stack-sm");
  root.appendChild(delegationHost);
  const evidencePanel = mk("div", "");
  const protoHost = mk("div", "stack-sm");
  const galleryHost = mk("div", "stack-sm");
  evidencePanel.append(protoHost, galleryHost);
  const checks = Array.isArray(entity.checks) ? entity.checks : [];
  if (checks.length > 0) {
    evidencePanel.appendChild(buildChecksSection(checks, { repo, csrf, notify }));
  }
  const diffFiles = Array.isArray(entity.diffFiles) ? entity.diffFiles : [];
  root.appendChild(
    buildApgTabs([
      { id: "evidence", label: "Evidence", panel: evidencePanel },
      {
        id: "diff",
        label: diffFiles.length > 0 ? `Diff (${diffFiles.length})` : "Diff",
        panel: buildDiffFilesPanel(diffFiles),
      },
      { id: "brief", label: "Brief & log", panel: buildBriefPanel(entity) },
    ]),
  );

  const runIds = collectEntityRunIds(entity, opts.runId || root.dataset.runId || "");
  void hydrateEvidenceGallery(galleryHost, repo, runIds, csrf);
  void import("./delegation-tree.js")
    .then((mod) => {
      if (delegationHost.isConnected) mod.renderDelegationTree(delegationHost, entity, runIds);
    })
    .catch(() => void 0);
  void import("./prototype-preview.js")
    .then((mod) => {
      if (protoHost.isConnected) {
        mod.renderPrototypePreview(protoHost, entity, {
          csrf,
          allowedRepositories: opts.allowedRepositories,
          notify,
        });
      }
    })
    .catch(() => void 0);
  const dock = document.getElementById("entity-decision-dock");
  if (dock instanceof HTMLElement) {
    renderDecisionDock(dock, entity, csrf, notify, opts.allowedRepositories);
  }
}
