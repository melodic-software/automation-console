import { signalLabelDescription } from "./hil-validation.js";
import {
  apiJson,
  errMsg,
  formatClientHilHint,
  isSafeHttpUrl,
  mk,
  mkBtn,
  mkField,
  mkSel,
  openModalShell,
  requestNavigation,
  showInlineError,
} from "./terminal-workspace-helpers.js";

/** @type {string} */
let cachedCsrf = "";
/** @type {readonly string[]} */
let cachedRepos = [];
/** @type {Record<string, readonly { name: string; allowedTargets: readonly string[] }[]>} */
let cachedAllowedLabelsByRepo = {};
/** @type {Record<string, readonly string[]>} */
let cachedAllowedWorkflowsByRepo = {};
/** @type {Map<string, any>} */
const inventoryCache = new Map();

export async function ensureEntitySession() {
  const data = /** @type {{
    csrfToken?: string;
    allowedRepositories?: string[];
    allowedLabelsByRepo?: Record<string, readonly { name: string; allowedTargets: readonly string[] }[]>;
    allowedWorkflowsByRepo?: Record<string, readonly string[]>;
  }} */ (await apiJson("/api/session").catch(() => ({})));
  if (typeof data.csrfToken === "string" && data.csrfToken) cachedCsrf = data.csrfToken;
  if (Array.isArray(data.allowedRepositories)) cachedRepos = data.allowedRepositories;
  if (data.allowedLabelsByRepo && typeof data.allowedLabelsByRepo === "object") {
    cachedAllowedLabelsByRepo = data.allowedLabelsByRepo;
  }
  if (data.allowedWorkflowsByRepo && typeof data.allowedWorkflowsByRepo === "object") {
    cachedAllowedWorkflowsByRepo = data.allowedWorkflowsByRepo;
  }
  return {
    csrf: cachedCsrf,
    repos: cachedRepos,
    allowedLabelsByRepo: cachedAllowedLabelsByRepo,
    allowedWorkflowsByRepo: cachedAllowedWorkflowsByRepo,
  };
}

/** @param {string} repo */
export async function getRepoInventory(repo) {
  if (inventoryCache.has(repo)) return inventoryCache.get(repo);
  const inv = await apiJson(`/api/inventory/${encodeURIComponent(repo)}`);
  if (/** @type {{ source?: string }} */ (inv)?.source === "github-live") {
    inventoryCache.set(repo, inv);
  }
  return inv;
}

/** @param {string} msg @param {"ok" | "warn" | "danger" | "info"} [tone] */
export function showEntityToast(msg, tone = "info") {
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const card = mk("div", `toast toast-${tone}`, msg);
  card.setAttribute("role", tone === "danger" ? "alert" : "status");
  stack.appendChild(card);
  window.setTimeout(() => card.remove(), 5500);
}

/** @param {any} inv @param {readonly any[]} policies @param {string} kind */
export function resolveAllowedLabels(inv, policies, kind) {
  const invByName = new Map(
    (Array.isArray(inv?.labels) ? inv.labels : []).map((/** @type {any} */ l) => [l.name, l]),
  );
  return policies
    .filter((p) => Array.isArray(p.allowedTargets) && p.allowedTargets.includes(kind))
    .map((p) => invByName.get(p.name) ?? { name: p.name, role: "hil-signal", description: "" });
}

/** @param {readonly string[]} repos @param {string} preferredRepo */
function mkRepoSelect(repos, preferredRepo) {
  const unallowedPref = Boolean(preferredRepo && !repos.includes(preferredRepo));
  /** @type {[string, string][]} */
  const options = repos.map((r) => [r, r]);
  if (unallowedPref) options.unshift(["", "Select an enabled repository…"]);
  const repoSel = mkSel(options);
  if (preferredRepo && !unallowedPref) repoSel.value = preferredRepo;
  return { repoSel, unallowedPref };
}

/** @param {string} repo @param {number} num */
function openIssue(repo, num) {
  requestNavigation(`/?open=${encodeURIComponent(`${repo}#issue-${num}`)}`);
}

/** @param {readonly any[]} labels */
export function mkLabelHints(labels) {
  const hints = mk("div", "stack-sm");
  for (const { name } of labels) {
    hints.append(mk("p", "muted", `${name}: ${signalLabelDescription(name)}`));
  }
  return hints;
}

/** @param {HTMLElement} labelBox @param {readonly any[]} issueLabels @param {Set<string>} chosenLabels */
function renderIssueLabelChips(labelBox, issueLabels, chosenLabels) {
  const chips = mk("div", "chip-group");
  labelBox.replaceChildren(chips, mkLabelHints(issueLabels));
  for (const l of issueLabels) {
    const chip = mkBtn(l.name, "ac-label-chip", () => {
      const on = chosenLabels.has(l.name);
      if (on) chosenLabels.delete(l.name);
      else chosenLabels.add(l.name);
      chip.setAttribute("aria-pressed", String(!on));
    });
    chip.setAttribute("aria-pressed", "false");
    if (l.description) chip.title = `${l.role}: ${l.description}`;
    chips.appendChild(chip);
  }
  if (issueLabels.length === 0) {
    chips.appendChild(mk("span", "muted", "No HIL issue labels configured."));
  }
}

/** @param {string} preferredRepo */
export async function openNewIssueModal(preferredRepo = "") {
  const { csrf, repos, allowedLabelsByRepo } = await ensureEntitySession();
  const form = mk("form", "ac-term-modal-form");
  const backdrop = openModalShell(form);
  const repoOptions = repos.length > 0 ? repos : preferredRepo ? [preferredRepo] : [];
  if (repoOptions.length === 0) {
    form.append(
      mk("h3", "", "Create new issue"),
      mk("p", "ac-term-error", formatClientHilHint("create issues")),
      mkBtn("Close", "btn btn-ghost", () => backdrop.remove()),
    );
    return;
  }
  const { repoSel, unallowedPref } = mkRepoSelect(repoOptions, preferredRepo);
  repoSel.required = true;
  const titleIn = Object.assign(mk("input"), {
    required: true,
    maxLength: 256,
    placeholder: "Concise issue title",
  });
  const bodyIn = Object.assign(mk("textarea"), {
    maxLength: 16000,
    placeholder: "Problem, context, goals, acceptance criteria…",
  });
  const labelBox = mk("div", "stack-sm");
  /** @type {Set<string>} */
  const chosenLabels = new Set();
  let labelLoadSeq = 0;

  const loadRepoLabels = async () => {
    const seq = ++labelLoadSeq;
    const reqRepo = repoSel.value;
    chosenLabels.clear();
    if (!reqRepo) {
      labelBox.replaceChildren(mk("span", "muted", "Choose an enabled repository first."));
      return;
    }
    labelBox.replaceChildren(mk("span", "muted", "Loading labels…"));
    try {
      const inv = await getRepoInventory(reqRepo).catch(() => ({ labels: [] }));
      if (seq !== labelLoadSeq || !labelBox.isConnected) return;
      const issueLabels = resolveAllowedLabels(inv, allowedLabelsByRepo[reqRepo] ?? [], "issue");
      renderIssueLabelChips(labelBox, issueLabels, chosenLabels);
    } catch (e) {
      if (seq === labelLoadSeq && labelBox.isConnected) {
        labelBox.replaceChildren(mk("span", "muted", errMsg(e)));
      }
    }
  };
  repoSel.addEventListener("change", () => void loadRepoLabels());
  void loadRepoLabels();

  const actions = mk("div", "ac-modal-actions");
  const cancelBtn = mkBtn("Cancel", "btn btn-ghost", () => backdrop.remove());
  const submitBtn = Object.assign(mk("button", "btn btn-primary", "Create issue"), {
    type: "submit",
  });
  actions.append(cancelBtn, submitBtn);

  const lLabels = mk("div", "stack-sm");
  lLabels.append(mk("span", "insp-label", "Labels (click to toggle)"), labelBox);

  form.append(mk("h3", "", "Create new GitHub issue"));
  if (unallowedPref) {
    form.append(
      mk(
        "p",
        "muted",
        `"${preferredRepo}" is not enabled for HIL actions. Select an enabled repository below.`,
      ),
    );
  }
  form.append(
    mkField("Repository", repoSel),
    mkField("Title", titleIn),
    mkField("Description", bodyIn),
    lLabels,
    actions,
  );
  form.onsubmit = (ev) => {
    ev.preventDefault();
    if (!repoSel.value) {
      showInlineError(form, "Select an enabled repository before creating an issue.");
      return;
    }
    submitBtn.disabled = true;
    void apiJson(
      "/api/hil/issue",
      "POST",
      {
        repository: repoSel.value,
        title: titleIn.value.trim(),
        body: bodyIn.value.trim(),
        labels: Array.from(chosenLabels),
      },
      csrf,
    )
      .then((res) => {
        const created =
          /** @type {{ issue?: { number?: number; repository?: string; url?: string } }} */ (res)
            .issue;
        backdrop.remove();
        showEntityToast(
          `Created ${created?.repository ?? repoSel.value}#${created?.number ?? ""}`,
          "ok",
        );
        if (created?.repository && created?.number) {
          openIssue(created.repository, created.number);
        }
      })
      .catch((e) => showInlineError(form, errMsg(e)))
      .finally(() => {
        submitBtn.disabled = false;
      });
  };
}

/** @param {string} repo @param {any} iss @param {HTMLElement} backdrop */
function renderIssueListRow(repo, iss, backdrop) {
  const row = mk("div", "ac-activity-item");
  const top = mk("div", "ac-issue-row-head");
  const btns = mk("div", "ac-issue-row-actions");
  btns.appendChild(
    mkBtn("Inspect", "btn btn-secondary btn-sm", () => {
      backdrop.remove();
      openIssue(repo, iss.number);
    }),
  );
  if (isSafeHttpUrl(iss.url)) {
    btns.appendChild(
      Object.assign(mk("a", "btn btn-ghost btn-sm", "GitHub ↗"), {
        href: iss.url,
        target: "_blank",
        rel: "noopener noreferrer",
      }),
    );
  }
  top.append(mk("strong", "ac-issue-row-title", `#${iss.number} ${iss.title}`), btns);
  const meta = mk("div", "badge-strip");
  meta.appendChild(mk("span", "meta-chip", `@${iss.author}`));
  if (iss.commentCount > 0) {
    const commentWord = iss.commentCount === 1 ? "comment" : "comments";
    meta.appendChild(mk("span", "meta-chip", `${iss.commentCount} ${commentWord}`));
  }
  for (const l of (iss.labels ?? []).slice(0, 5)) {
    meta.appendChild(mk("span", "badge badge-neutral", l.name));
  }
  row.append(top, meta);
  return row;
}

/** @param {HTMLElement} list @param {string} repo @param {string} state @param {readonly any[]} issues @param {HTMLElement} backdrop */
function renderBrowseIssuesList(list, repo, state, issues, backdrop) {
  list.replaceChildren();
  if (issues.length === 0) {
    list.appendChild(mk("p", "muted", `No ${state} issues in ${repo}.`));
    return;
  }
  for (const iss of issues) list.appendChild(renderIssueListRow(repo, iss, backdrop));
}

/** @param {string} preferredRepo */
export async function openBrowseIssuesModal(preferredRepo = "") {
  const { repos } = await ensureEntitySession();
  const wrap = mk("div", "stack-md");
  const backdrop = openModalShell(wrap);
  const scopeSelect = document.getElementById("scope-repo-select");
  const fallbackRepos =
    scopeSelect instanceof HTMLSelectElement
      ? Array.from(scopeSelect.options)
          .map((o) => o.value)
          .filter(Boolean)
      : [];
  const allRepos = repos.length > 0 ? repos : fallbackRepos;
  if (allRepos.length === 0) {
    wrap.append(
      mk("h3", "", "Repository issues"),
      mk("p", "muted", "No repositories available."),
      mkBtn("Close", "btn btn-ghost", () => backdrop.remove()),
    );
    return;
  }
  const head = mk("div", "between");
  head.append(
    mk("h3", "", "Browse repository issues"),
    mkBtn("Close", "btn btn-ghost btn-sm", () => backdrop.remove()),
  );
  const { repoSel, unallowedPref } = mkRepoSelect(allRepos, preferredRepo);
  const stateSel = mkSel([
    ["open", "Open"],
    ["closed", "Closed"],
    ["all", "All"],
  ]);
  const newBtn = mkBtn("+ New issue", "btn btn-primary btn-sm", () => {
    backdrop.remove();
    void openNewIssueModal(repoSel.value);
  });
  const controls = mk("div", "ac-browse-controls");
  controls.append(repoSel, stateSel, newBtn);
  const list = mk("div", "ac-activity-list");
  let loadSeq = 0;
  const emptyPrompt = unallowedPref
    ? `"${preferredRepo}" is not enabled for HIL reads. Select an enabled repository above.`
    : "Select a repository above.";

  const load = async () => {
    const seq = ++loadSeq;
    const reqRepo = repoSel.value;
    const reqState = stateSel.value;
    if (!reqRepo) {
      list.replaceChildren(mk("p", "muted", emptyPrompt));
      return;
    }
    list.replaceChildren(mk("p", "muted", "Loading issues…"));
    try {
      const res = /** @type {{ issues?: any[] }} */ (
        await apiJson(
          `/api/entity/issues?repo=${encodeURIComponent(reqRepo)}&state=${encodeURIComponent(reqState)}`,
        )
      );
      if (seq !== loadSeq || !list.isConnected) return;
      renderBrowseIssuesList(
        list,
        reqRepo,
        reqState,
        Array.isArray(res?.issues) ? res.issues : [],
        backdrop,
      );
    } catch (e) {
      if (seq === loadSeq && list.isConnected) {
        list.replaceChildren(mk("p", "ac-term-error", errMsg(e)));
      }
    }
  };
  repoSel.addEventListener("change", () => void load());
  stateSel.addEventListener("change", () => void load());
  wrap.append(head, controls, list);
  void load();
}
