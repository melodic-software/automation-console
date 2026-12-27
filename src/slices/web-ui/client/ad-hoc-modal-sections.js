import { mk, mkBtn } from "./terminal-workspace-helpers.js";

export const MAX_PROMPT_CHARS = 4000;
export const MAX_CONTEXT_REPOS = 5;
export const MAX_PREFETCH_URLS = 10;
export const MAX_PREFETCH_URLS_LEN = 4096;
export const MAX_EXCLUDE_PATHS = 50;
export const MAX_EXCLUDE_PATTERN_CHARS = 200;
export const MAX_EXCLUDE_PATHS_LEN = 2048;

const SAFE_BRANCH_TOKEN_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/u;
const DISALLOWED_BIDI_RE = /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/u;

/** @param {string} raw */
function hasDisallowedControlOrBidi(raw) {
  if (DISALLOWED_BIDI_RE.test(raw)) return true;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** @param {string} rawText */
export function parseClientPrefetchLines(rawText) {
  const lines = rawText
    .split(/[\r\n,]+/u)
    .map((line) => line.trim())
    .filter(Boolean);
  /** @type {string[]} */
  const urls = [];
  for (const line of lines) {
    if (hasDisallowedControlOrBidi(line) || /\s/u.test(line)) {
      return { ok: false, urls: [], error: `Invalid prefetch URL: "${line}"` };
    }
    let parsed;
    try {
      parsed = new URL(line);
    } catch {
      return { ok: false, urls: [], error: `Invalid prefetch URL: "${line}"` };
    }
    if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
      return {
        ok: false,
        urls: [],
        error: `Prefetch URL must use https: without credentials ("${line}")`,
      };
    }
    const normalized = parsed.toString();
    if (!urls.includes(normalized)) urls.push(normalized);
    if (urls.length > MAX_PREFETCH_URLS) {
      return { ok: false, urls: [], error: `At most ${MAX_PREFETCH_URLS} prefetch URLs allowed.` };
    }
  }
  if (urls.join("\n").length > MAX_PREFETCH_URLS_LEN) {
    return {
      ok: false,
      urls: [],
      error: `Prefetch URLs exceed maximum length (${MAX_PREFETCH_URLS_LEN} chars).`,
    };
  }
  return { ok: true, urls, error: "" };
}

/** @param {string} raw */
export function isValidClientBaseBranch(raw) {
  if (!SAFE_BRANCH_TOKEN_RE.test(raw)) return false;
  if (raw.startsWith("refs/")) return false;
  if (raw.includes("..") || raw.includes("//")) return false;
  if (raw.endsWith("/") || raw.endsWith(".") || raw.endsWith(".lock")) return false;
  return !raw.split("/").some((segment) => segment === "" || segment.startsWith("."));
}

/** @param {string} cleaned */
function isUnsafeClientExcludePattern(cleaned) {
  return (
    hasDisallowedControlOrBidi(cleaned) ||
    cleaned.startsWith("/") ||
    cleaned.startsWith("!") ||
    cleaned.startsWith("-") ||
    cleaned.includes("\\") ||
    /[{}[\]]/u.test(cleaned) ||
    cleaned.split("/").some((segment) => segment === "..")
  );
}

/** @param {string} rawText */
export function parseClientExcludePaths(rawText) {
  const items = rawText
    .split(/[\r\n,]+/u)
    .map((line) => line.trim().replace(/^\.\//u, ""))
    .filter(Boolean);
  /** @type {string[]} */
  const paths = [];
  for (const item of items) {
    if (item.length > MAX_EXCLUDE_PATTERN_CHARS) {
      return {
        ok: false,
        paths: [],
        error: `Exclude path exceeds ${MAX_EXCLUDE_PATTERN_CHARS} characters ("${item}")`,
      };
    }
    if (isUnsafeClientExcludePattern(item)) {
      return {
        ok: false,
        paths: [],
        error: `Exclude path must be a safe relative glob ("${item}")`,
      };
    }
    if (!paths.includes(item)) paths.push(item);
    if (paths.length > MAX_EXCLUDE_PATHS) {
      return {
        ok: false,
        paths: [],
        error: `At most ${MAX_EXCLUDE_PATHS} exclude path patterns allowed.`,
      };
    }
  }
  if (paths.join("\n").length > MAX_EXCLUDE_PATHS_LEN) {
    return {
      ok: false,
      paths: [],
      error: `Exclude paths exceed maximum length (${MAX_EXCLUDE_PATHS_LEN} chars).`,
    };
  }
  return { ok: true, paths, error: "" };
}

/** @param {readonly string[]} fleetRepos @param {() => string} getTargetRepo @param {() => void} [onChange] */
export function buildContextPrefetchSection(fleetRepos, getTargetRepo, onChange) {
  /** @type {Set<string>} */
  const selected = new Set();
  const details = mk("details", "calm-details");
  const summary = mk("summary", "");
  const countBadge = mk("span", "muted tnum", "0 selected");
  summary.append(mk("span", "", "Context & Prefetch (optional)"), countBadge);
  details.appendChild(summary);

  const chipWrap = mk("div", "cap-chip-grid");
  chipWrap.setAttribute("role", "group");
  chipWrap.setAttribute("aria-label", "Additional read-only context repositories");

  const extraInput = Object.assign(mk("input", "field-input"), {
    maxLength: 500,
    placeholder: "Additional same-org repos (comma-separated owner/repo)",
  });
  const prefetchArea = Object.assign(mk("textarea", "field-input ad-hoc-prefetch"), {
    maxLength: MAX_PREFETCH_URLS_LEN,
    placeholder: "https://docs.github.com/... (HTTPS URLs, 1 per line or comma-separated, max 10)",
  });

  const countContextItems = () => {
    const extraCount = extraInput.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean).length;
    const urlCount = prefetchArea.value
      .split(/[\r\n,]+/u)
      .map((s) => s.trim())
      .filter(Boolean).length;
    return { totalRepos: selected.size + extraCount, urlCount };
  };

  const syncSummary = () => {
    const { totalRepos, urlCount } = countContextItems();
    countBadge.textContent =
      totalRepos || urlCount ? `${totalRepos} repo(s) · ${urlCount} URL(s)` : "0 selected";
    onChange?.();
  };

  const renderRepoChips = () => {
    const target = getTargetRepo();
    const targetOwner = (target.split("/")[0] || "").toLowerCase();
    const candidates = fleetRepos.filter(
      (r) =>
        r !== target && (!targetOwner || (r.split("/")[0] || "").toLowerCase() === targetOwner),
    );
    const candidateSet = new Set(candidates);
    for (const s of [...selected]) {
      if (!candidateSet.has(s)) selected.delete(s);
    }
    chipWrap.replaceChildren();
    if (candidates.length === 0) {
      chipWrap.appendChild(
        mk("span", "muted", "No other same-owner fleet repos available for quick chips."),
      );
    }
    for (const slug of candidates) {
      const shortName = slug.split("/")[1] || slug;
      const chip = mkBtn(shortName, "cap-chip", () => {
        if (selected.has(slug)) selected.delete(slug);
        else if (selected.size < MAX_CONTEXT_REPOS) selected.add(slug);
        chip.setAttribute("aria-pressed", String(selected.has(slug)));
        syncSummary();
      });
      chip.title = slug;
      chip.setAttribute("aria-pressed", String(selected.has(slug)));
      chipWrap.appendChild(chip);
    }
    syncSummary();
  };

  extraInput.addEventListener("input", syncSummary);
  prefetchArea.addEventListener("input", syncSummary);
  renderRepoChips();

  const extraLbl = mk("label", "stack-sm");
  extraLbl.append(mk("span", "muted", "Additional same-org context repositories"), extraInput);
  const inner = mk("div", "details-body stack-sm");
  const repoSec = mk("div", "stack-sm");
  repoSec.append(
    mk("span", "muted", `Context repos (max ${MAX_CONTEXT_REPOS}, read-only sibling clones)`),
    chipWrap,
    extraLbl,
  );
  const urlLbl = mk("label", "stack-sm");
  urlLbl.append(
    mk("span", "muted", "Prefetch URLs (HTTPS URLs, 1 per line or comma-separated)"),
    prefetchArea,
  );
  inner.append(repoSec, urlLbl);
  details.appendChild(inner);

  const hasContext = () => {
    const { totalRepos, urlCount } = countContextItems();
    return totalRepos > 0 || urlCount > 0;
  };

  const collect = () => {
    const extras = extraInput.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const mergedRepos = [...new Set([...selected, ...extras])];
    if (mergedRepos.length > MAX_CONTEXT_REPOS) {
      return {
        ok: false,
        contextRepos: [],
        prefetchUrls: [],
        error: `Select at most ${MAX_CONTEXT_REPOS} context repositories.`,
      };
    }
    const urlCheck = parseClientPrefetchLines(prefetchArea.value);
    if (!urlCheck.ok) {
      return { ok: false, contextRepos: [], prefetchUrls: [], error: urlCheck.error };
    }
    return { ok: true, contextRepos: mergedRepos, prefetchUrls: urlCheck.urls, error: "" };
  };

  return { el: details, renderRepoChips, hasContext, collect };
}

/** @param {() => { mode: string; hasExternalContext: boolean }} getModeContext */
export function buildAdvancedOptionsSection(getModeContext) {
  const wrap = mk("div", "ad-hoc-disclosure stack-sm");
  const badge = mk("span", "muted tnum", "Default");
  const toggleBtn = mk("button", "btn btn-ghost btn-sm ad-hoc-disclosure-btn");
  toggleBtn.type = "button";
  toggleBtn.setAttribute("aria-expanded", "false");
  toggleBtn.setAttribute("aria-controls", "ad-hoc-advanced-panel");
  toggleBtn.append(mk("span", "", "Advanced options"), badge);

  const panel = mk("div", "ad-hoc-advanced-panel stack-sm");
  panel.id = "ad-hoc-advanced-panel";
  panel.hidden = true;

  const holdCheck = Object.assign(mk("input"), { type: "checkbox" });
  const holdLbl = mk("label", "ad-hoc-checkbox-row");
  holdLbl.append(holdCheck, mk("span", "", "Hold for human review (needs-human)"));

  const holdHint = mk(
    "p",
    "muted",
    "Ready PRs with external context automatically apply needs-human hold.",
  );
  holdHint.hidden = true;

  const excludeArea = Object.assign(mk("textarea", "field-input ad-hoc-prefetch"), {
    maxLength: MAX_EXCLUDE_PATHS_LEN,
    placeholder: "dist/**, generated/** (relative path globs, 1 per line or comma-separated)",
  });
  const excludeLbl = mk("label", "stack-sm");
  excludeLbl.append(mk("span", "muted", "Exclude paths (optional)"), excludeArea);

  const baseBranchInput = Object.assign(mk("input", "field-input"), {
    maxLength: 128,
    placeholder: "main (default)",
  });
  const baseBranchLbl = mk("label", "stack-sm");
  baseBranchLbl.append(mk("span", "muted", "Base branch (optional)"), baseBranchInput);

  const syncSummary = () => {
    const state = getModeContext();
    const autoHold = state.mode === "pr" && state.hasExternalContext;
    holdHint.hidden = !autoHold;
    const activeCount =
      Number(holdCheck.checked || autoHold) +
      Number(excludeArea.value.trim() !== "") +
      Number(baseBranchInput.value.trim() !== "");
    badge.textContent = activeCount > 0 ? `${activeCount} set` : "Default";
  };

  toggleBtn.addEventListener("click", () => {
    const nextOpen = panel.hidden;
    panel.hidden = !nextOpen;
    toggleBtn.setAttribute("aria-expanded", String(nextOpen));
  });
  holdCheck.addEventListener("change", syncSummary);
  excludeArea.addEventListener("input", syncSummary);
  baseBranchInput.addEventListener("input", syncSummary);

  panel.append(holdLbl, holdHint, excludeLbl, baseBranchLbl);
  wrap.append(toggleBtn, panel);
  syncSummary();

  const collect = () => {
    const excludeCheck = parseClientExcludePaths(excludeArea.value);
    if (!excludeCheck.ok) {
      return {
        ok: false,
        hold: false,
        excludePaths: [],
        baseBranch: "",
        error: excludeCheck.error,
      };
    }
    const baseBranch = baseBranchInput.value.trim();
    if (baseBranch !== "" && !isValidClientBaseBranch(baseBranch)) {
      return {
        ok: false,
        hold: false,
        excludePaths: [],
        baseBranch: "",
        error: `Invalid base branch "${baseBranch}".`,
      };
    }
    return {
      ok: true,
      hold: holdCheck.checked,
      excludePaths: excludeCheck.paths,
      baseBranch,
      error: "",
    };
  };

  return {
    el: wrap,
    toggleBtn,
    panel,
    holdCheck,
    excludeArea,
    baseBranchInput,
    syncSummary,
    collect,
  };
}
