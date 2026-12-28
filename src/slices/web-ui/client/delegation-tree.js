import { mk, mkBtn } from "./terminal-workspace-helpers.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const CROSS_REF_RE = /\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,7})\b/gu;

/** @param {string} tag @param {Record<string, string>} attrs */
function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/**
 * @typedef {{ id: string; repo: string; title: string; status: string; tone: string; runId?: string; provenance: string }} DelegationNode
 */

const DEPENDENCY_TONES = new Map([
  ["done", "ok"],
  ["in-flight", "info"],
  ["blocked", "warn"],
  ["ready", "neutral"],
]);

/**
 * Badge for a sub-issue: the server's dependency status, else open/closed state.
 * @param {any} sub
 * @returns {{ status: string; tone: string }}
 */
export function subIssueBadge(sub) {
  const dependency = sub?.dependencyStatus;
  const tone = DEPENDENCY_TONES.get(dependency?.kind);
  if (tone) return { status: String(dependency.label), tone };
  const closed = /^(?:closed|merged)$/iu.test(String(sub?.state || "open"));
  return closed ? { status: "Done", tone: "ok" } : { status: "Active", tone: "info" };
}

/** @param {any} entity @param {string} repo @param {Set<string>} seen @param {DelegationNode[]} nodes */
function appendSubIssueNodes(entity, repo, seen, nodes) {
  if (!Array.isArray(entity?.subIssues)) return;
  for (const sub of entity.subIssues) {
    const subRepo = String(sub?.repository || repo);
    const ref = `${subRepo}#${sub?.number ?? ""}`;
    if (seen.has(ref)) continue;
    seen.add(ref);
    nodes.push({
      id: ref,
      repo: subRepo,
      title: String(sub?.title || ref),
      ...subIssueBadge(sub),
      provenance: "GitHub sub-issue · single-repo scope",
    });
  }
}

/** @param {any} entity @param {string} repo @param {Set<string>} seen @param {DelegationNode[]} nodes */
function appendCrossRefNodes(entity, repo, seen, nodes) {
  const selfRef = `${repo}#${entity?.number}`;
  for (const m of String(entity?.body || "").matchAll(CROSS_REF_RE)) {
    const ref = `${m[1]}#${m[2]}`;
    if (seen.has(ref) || ref === selfRef) continue;
    seen.add(ref);
    nodes.push({
      id: ref,
      repo: String(m[1]),
      title: `Linked work item ${ref}`,
      status: "Linked",
      tone: "neutral",
      provenance: "Cross-repo reference",
    });
    if (nodes.length >= 6) break;
  }
}

/** @param {readonly string[]} runIds @param {string} repo @param {Set<string>} seen @param {DelegationNode[]} nodes */
function appendRunNodes(runIds, repo, seen, nodes) {
  for (const runId of runIds.slice(0, 3)) {
    const key = `run:${runId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    nodes.push({
      id: `Run #${runId}`,
      repo,
      title: `Workflow run #${runId}`,
      status: "Observed",
      tone: "info",
      runId,
      provenance: `Run #${runId} · inspectable trace`,
    });
  }
}

/** @param {any} entity @param {readonly string[]} runIds */
function collectDelegationNodes(entity, runIds) {
  /** @type {DelegationNode[]} */
  const nodes = [];
  const seen = new Set();
  const repo = String(entity?.repository || "");
  appendSubIssueNodes(entity, repo, seen, nodes);
  appendCrossRefNodes(entity, repo, seen, nodes);
  appendRunNodes(runIds, repo, seen, nodes);
  return nodes;
}

/** @param {readonly { tone: string }[]} nodes */
function buildRollupBarSvg(nodes) {
  const counts = { ok: 0, info: 0, warn: 0, danger: 0, neutral: 0 };
  for (const n of nodes) {
    if (n.tone in counts) counts[/** @type {keyof typeof counts} */ (n.tone)] += 1;
    else counts.neutral += 1;
  }
  const total = Math.max(1, nodes.length);
  const svg = svgEl("svg", {
    class: "delegation-rollup-svg",
    viewBox: "0 0 100 6",
    role: "img",
    "aria-label": `Delegation rollup: ${counts.ok} done, ${counts.info} active, ${counts.warn} waiting, ${counts.neutral} other, ${counts.danger} failed`,
  });
  svg.appendChild(
    svgEl("rect", { x: "0", y: "0", width: "100", height: "6", fill: "var(--surface-track)" }),
  );
  const tones = /** @type {const} */ ([
    ["ok", "var(--tone-ok)"],
    ["info", "var(--tone-info)"],
    ["warn", "var(--tone-warn)"],
    ["danger", "var(--tone-danger)"],
    ["neutral", "var(--tone-neutral)"],
  ]);
  let cursor = 0;
  for (const [key, fill] of tones) {
    const val = counts[key];
    if (val <= 0) continue;
    const width = (val / total) * 100;
    svg.appendChild(
      svgEl("rect", {
        x: cursor.toFixed(1),
        y: "0",
        width: width.toFixed(1),
        height: "6",
        fill,
        stroke: "var(--surface)",
        "stroke-width": "0.6",
      }),
    );
    cursor += width;
  }
  return svg;
}

/** @param {string} runId @param {string} repo */
function openTraceInspector(runId, repo) {
  const proxy = mkBtn("", "", () => void 0);
  proxy.dataset.inspectRun = runId;
  proxy.dataset.inspectRepo = repo;
  proxy.dataset.inspectMode = "transcript";
  document.body.appendChild(proxy);
  proxy.click();
  proxy.remove();
}

/**
 * Render Parent / Sub-Issue delegation rollup tree inside the entity inspector.
 * @param {HTMLElement} host
 * @param {any} entity
 * @param {readonly string[]} runIds
 */
export function renderDelegationTree(host, entity, runIds) {
  const nodes = collectDelegationNodes(entity, runIds);
  if (nodes.length === 0) {
    host.replaceChildren();
    return;
  }
  const card = mk("section", "delegation-tree");
  card.setAttribute("aria-label", "Delegation tree");

  const head = mk("div", "between");
  const title = mk("strong", "", `Delegation & linked runs (${nodes.length})`);
  const parentRef = `${entity?.repository || ""}#${entity?.number || ""}`;
  head.append(title, mk("span", "mono muted", parentRef));
  card.append(head, buildRollupBarSvg(nodes));

  const tree = mk("div", "tree-children");
  tree.setAttribute("role", "tree");
  tree.setAttribute("aria-label", "Linked sub-issues and runs");

  /** @type {HTMLElement[]} */
  const focusables = [];
  nodes.forEach((node, idx) => {
    const row = mk("div", "tree-node");
    row.setAttribute("role", "treeitem");
    row.tabIndex = idx === 0 ? 0 : -1;
    const left = mk("div", "stack-sm");
    left.append(mk("strong", "", node.title), mk("span", "muted mono", node.provenance));
    const right = mk("div", "flex-row");
    right.appendChild(mk("span", `badge badge-${node.tone}`, node.status));
    if (node.runId) {
      right.appendChild(
        mkBtn("Inspect trace", "btn btn-ghost btn-sm", () =>
          openTraceInspector(node.runId || "", node.repo),
        ),
      );
    }
    row.append(left, right);
    row.addEventListener("keydown", (ev) => {
      let next = -1;
      if (ev.key === "ArrowDown") next = (idx + 1) % focusables.length;
      else if (ev.key === "ArrowUp") next = (idx - 1 + focusables.length) % focusables.length;
      else if (ev.key === "Home") next = 0;
      else if (ev.key === "End") next = focusables.length - 1;
      if (next < 0) return;
      ev.preventDefault();
      focusables.forEach((el, i) => {
        el.tabIndex = i === next ? 0 : -1;
      });
      focusables[next]?.focus();
    });
    focusables.push(row);
    tree.appendChild(row);
  });

  card.appendChild(tree);
  host.replaceChildren(card);
}
