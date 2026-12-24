import { apiJson, errMsg, mk, mkBtn, mkSel } from "./terminal-workspace-helpers.js";

/**
 * @typedef {{
 *   readonly id?: string;
 *   readonly label?: string;
 *   readonly name?: string;
 *   readonly root?: string;
 *   readonly path: string;
 *   readonly isGitRepo?: boolean;
 * }} LocationEntry
 * @typedef {{
 *   readonly homeDir?: string;
 *   readonly defaultWorkspace?: string;
 *   readonly common?: readonly LocationEntry[];
 *   readonly repos?: readonly LocationEntry[];
 *   readonly recent?: readonly LocationEntry[];
 * }} LocationsData
 */

/**
 * @param {readonly LocationEntry[]} entries
 * @param {string} shortName
 * @returns {string}
 */
function findUniqueBasenamePath(entries, shortName) {
  /** @type {Set<string>} */
  const matches = new Set();
  for (const item of entries) {
    const p = (item.path || "").toLowerCase();
    const n = (item.name || item.label || "").toLowerCase();
    if (n === shortName || p.endsWith(`/${shortName}`)) matches.add(item.path);
  }
  return matches.size === 1 ? ([...matches][0] ?? "") : "";
}

/**
 * @param {LocationsData | null | undefined} locations
 * @param {string | undefined} repo
 * @returns {string}
 */
export function matchRepoLocationPath(locations, repo) {
  const clean = (repo || "").trim().toLowerCase();
  if (!clean || !locations) return "";
  const all = [
    ...(locations.repos ?? []),
    ...(locations.recent ?? []),
    ...(locations.common ?? []),
  ];
  const hasOwner = clean.includes("/");
  if (hasOwner) {
    const exact = all.find((item) => (item.path || "").toLowerCase().endsWith(`/${clean}`));
    if (exact) return exact.path;
  }
  const shortName = hasOwner ? clean.slice(clean.lastIndexOf("/") + 1) : clean;
  return findUniqueBasenamePath(all, shortName);
}

/**
 * @param {LocationsData} locations
 * @returns {Array<readonly [string, string]>}
 */
function buildQuickLocationOptions(locations) {
  /** @type {Array<readonly [string, string]>} */
  const items = [["", "Quick jump to workspace…"]];
  const seen = new Set();
  /** @param {string} group @param {string} pathStr @param {string} label */
  const push = (group, pathStr, label) => {
    if (!pathStr || seen.has(pathStr)) return;
    seen.add(pathStr);
    items.push([pathStr, `${group}: ${label}`]);
  };
  if (locations.defaultWorkspace)
    push("Default", locations.defaultWorkspace, locations.defaultWorkspace);
  for (const r of locations.repos ?? []) push("Repo", r.path, r.name || r.path);
  for (const c of locations.common ?? []) push("Common", c.path, c.label || c.path);
  for (const rec of locations.recent ?? []) push("Recent", rec.path, rec.name || rec.path);
  return items;
}

/**
 * @param {{
 *   readonly initialCwd?: string;
 *   readonly onCwdChange: (cwd: string) => void;
 * }} opts
 */
export function createWorkspacePicker(opts) {
  const container = mk("div", "stack-sm");
  const quickSel = mkSel([["", "Quick jump to workspace…"]]);
  const cwdIn = Object.assign(mk("input"), {
    value: opts.initialCwd || "",
    placeholder: "Workspace directory",
  });
  const browseBtn = mkBtn("Browse…", "btn btn-ghost btn-sm", () => {
    fsPanel.hidden = !fsPanel.hidden;
    if (!fsPanel.hidden) void loadDir(cwdIn.value.trim());
  });
  const cwdRow = mk("div", "ac-term-cwd-row");
  cwdRow.append(cwdIn, browseBtn);
  const fsPanel = mk("div", "ac-term-fs-panel");
  fsPanel.hidden = true;

  /** @param {string} nextPath */
  const setCwd = (nextPath) => {
    cwdIn.value = nextPath;
    opts.onCwdChange(nextPath);
  };
  quickSel.addEventListener("change", () => {
    if (quickSel.value) setCwd(quickSel.value);
  });
  cwdIn.addEventListener("change", () => opts.onCwdChange(cwdIn.value.trim()));

  /** @param {string} rawPath */
  const loadDir = async (rawPath) => {
    fsPanel.replaceChildren(mk("p", "muted", "Loading directories…"));
    try {
      const q = rawPath ? `?path=${encodeURIComponent(rawPath)}` : "";
      const res =
        /** @type {{ currentPath: string; parentPath: string | null; breadcrumbs: readonly { name: string; path: string }[]; entries: readonly { name: string; path: string; isGitRepo: boolean }[]; truncated: boolean }} */ (
          await apiJson(`/api/fs/browse${q}`)
        );
      renderBrowseResult(res);
    } catch (e) {
      fsPanel.replaceChildren(mk("p", "ac-term-error", errMsg(e)));
    }
  };

  /**
   * @param {{ currentPath: string; parentPath: string | null; breadcrumbs: readonly { name: string; path: string }[]; entries: readonly { name: string; path: string; isGitRepo: boolean }[]; truncated: boolean }} res
   */
  const renderBrowseResult = (res) => {
    const crumbs = mk("div", "ac-term-fs-crumbs");
    for (const c of res.breadcrumbs ?? []) {
      crumbs.appendChild(mkBtn(c.name, "btn btn-ghost btn-sm", () => void loadDir(c.path)));
    }
    const bar = mk("div", "ac-term-fs-entry");
    if (res.parentPath) {
      bar.appendChild(
        mkBtn(".. Parent", "btn btn-ghost btn-sm", () => void loadDir(res.parentPath || "")),
      );
    }
    bar.appendChild(
      mkBtn("Use this folder", "btn btn-primary btn-sm", () => {
        setCwd(res.currentPath);
        fsPanel.hidden = true;
      }),
    );
    const list = mk("div", "ac-term-fs-list");
    for (const entry of res.entries ?? []) {
      const row = mk("div", "ac-term-fs-entry");
      const label = entry.isGitRepo ? `${entry.name} [git]` : entry.name;
      row.append(
        mkBtn(label, "btn btn-ghost btn-sm", () => void loadDir(entry.path)),
        mkBtn("Select", "btn btn-ghost btn-sm", () => {
          setCwd(entry.path);
          fsPanel.hidden = true;
        }),
      );
      list.appendChild(row);
    }
    if ((res.entries ?? []).length === 0) list.appendChild(mk("p", "muted", "No subdirectories."));
    fsPanel.replaceChildren(crumbs, bar, list);
  };

  /** @param {LocationsData} locations */
  const applyLocations = (locations) => {
    const optsList = buildQuickLocationOptions(locations);
    quickSel.replaceChildren();
    for (const [value, text] of optsList) {
      quickSel.appendChild(Object.assign(mk("option", "", text), { value }));
    }
    if (!cwdIn.value.trim() && locations.defaultWorkspace) {
      setCwd(locations.defaultWorkspace);
    }
  };

  container.append(quickSel, cwdRow, fsPanel);
  return {
    element: container,
    getCwd: () => cwdIn.value.trim(),
    setCwd,
    applyLocations,
  };
}
