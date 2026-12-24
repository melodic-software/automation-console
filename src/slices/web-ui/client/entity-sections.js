import { mk } from "./terminal-workspace-helpers.js";

const CHECK_BUCKETS = ["failed", "pending", "passed", "skipped"];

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

/** @param {readonly any[]} checks */
function buildChecksSection(checks) {
  const chkSec = mk("section", "insp-section");
  const sorted = sortChecksBySeverity(checks);
  const counts = [0, 0, 0, 0];
  for (const c of sorted) {
    const rank = checkSeverityRank(checkStatusText(c));
    counts[rank] = (counts[rank] ?? 0) + 1;
  }
  const summary = counts
    .map((n, i) => (n > 0 ? `${n} ${CHECK_BUCKETS[i]}` : ""))
    .filter(Boolean)
    .join(" · ");
  chkSec.appendChild(
    mk(
      "span",
      "insp-label",
      summary ? `Checks (${checks.length}) · ${summary}` : `Checks (${checks.length})`,
    ),
  );
  const list = mk("div", "stack-sm");
  for (const c of sorted.slice(0, 12)) {
    const row = mk("div", "ac-check-row");
    row.append(
      mk("span", "", String(c.name || c.context || "Check")),
      mk("span", "meta-chip", checkStatusText(c)),
    );
    list.appendChild(row);
  }
  chkSec.appendChild(list);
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
    if (item.body) card.appendChild(mk("div", "ac-activity-body", item.body.slice(0, 600)));
    list.appendChild(card);
  }
  actSec.appendChild(list);
  return actSec;
}

/** @param {HTMLElement} root @param {any} entity */
export function renderLiveEntityContent(root, entity) {
  const sheetTitle = document.querySelector("#item-inspector-sheet .inspector-sheet-title");
  if (sheetTitle && entity.title) sheetTitle.textContent = entity.title;
  if (Array.isArray(entity.labels)) syncInspectorLabelStrip(entity.labels);

  root.replaceChildren();
  const metaRow = mk("div", "badge-strip");
  if (entity.state) metaRow.appendChild(mk("span", "badge badge-info", String(entity.state)));
  if (entity.author) metaRow.appendChild(mk("span", "meta-chip", `@${entity.author}`));
  if (entity.workStatus) metaRow.appendChild(mk("span", "badge badge-warn", entity.workStatus));
  root.appendChild(metaRow);

  if (typeof entity.body === "string" && entity.body.trim()) {
    const descSec = mk("section", "insp-section");
    descSec.append(
      mk("span", "insp-label", "Description"),
      mk("div", "ac-entity-prose", entity.body.trim()),
    );
    root.appendChild(descSec);
  }

  const checks = Array.isArray(entity.checks) ? entity.checks : [];
  if (checks.length > 0) root.appendChild(buildChecksSection(checks));
  root.appendChild(buildActivitySection(Array.isArray(entity.activity) ? entity.activity : []));
}
