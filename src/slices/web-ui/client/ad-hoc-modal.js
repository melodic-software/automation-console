import { ensureEntitySession } from "./entity-issue-modals.js";
import { closeOverlay, openOverlay } from "./overlays.js";
import {
  apiJson,
  errMsg,
  formatClientHilHint,
  mk,
  mkBtn,
  mkSel,
} from "./terminal-workspace-helpers.js";

const CANONICAL_CAPABILITIES = [
  "simplify-code",
  "tidy-code",
  "scan-architecture",
  "doc-ablation",
  "retro-audit",
  "perf-hill-climb",
];
const MAX_PROMPT_CHARS = 8000;
const MAX_CONTEXT_REPOS = 5;
const MAX_PREFETCH_URLS = 10;

/** @type {{ showToast?: (msg: string, tone: string, opts?: any) => void }} */
let modalHooks = {};

/** @param {string} repo @param {Record<string, readonly string[]>} byRepo */
function resolveAdHocWorkflowName(repo, byRepo) {
  const list = Array.isArray(byRepo[repo]) ? byRepo[repo] : [];
  if (list.includes("on-ad-hoc-agent.yml")) return "on-ad-hoc-agent.yml";
  if (list.includes("ad-hoc-agent.yml")) return "ad-hoc-agent.yml";
  return "on-ad-hoc-agent.yml";
}

/** @param {string} rawText */
function parseClientPrefetchLines(rawText) {
  const lines = rawText
    .split(/[\r\n]+/u)
    .map((line) => line.trim())
    .filter(Boolean);
  /** @type {string[]} */
  const urls = [];
  for (const line of lines) {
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
    if (!urls.includes(parsed.toString())) urls.push(parsed.toString());
    if (urls.length > MAX_PREFETCH_URLS) {
      return { ok: false, urls: [], error: `At most ${MAX_PREFETCH_URLS} prefetch URLs allowed.` };
    }
  }
  return { ok: true, urls, error: "" };
}

/** @param {readonly string[]} fleetRepos @param {() => string} getTargetRepo */
function buildContextPrefetchSection(fleetRepos, getTargetRepo) {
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
    maxLength: 1000,
    placeholder: "https://docs.github.com/... (1 HTTPS URL per line, max 10)",
  });

  const syncSummary = () => {
    const extraCount = extraInput.value
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean).length;
    const urlCount = prefetchArea.value
      .split(/[\r\n]+/u)
      .map((s) => s.trim())
      .filter(Boolean).length;
    const totalRepos = selected.size + extraCount;
    countBadge.textContent =
      totalRepos || urlCount ? `${totalRepos} repo(s) · ${urlCount} URL(s)` : "0 selected";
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
  urlLbl.append(mk("span", "muted", "Prefetch URLs (1 HTTPS URL per line)"), prefetchArea);
  inner.append(repoSec, urlLbl);
  details.appendChild(inner);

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

  return { el: details, renderRepoChips, collect };
}

/** @param {{ repo: string; workflow: string; ref: string; mode: string; capability: string; instructions: string; artifactRef: string; contextRepos: readonly string[]; prefetchUrls: readonly string[] }} p */
function buildAdHocPayload(p) {
  /** @type {Record<string, unknown>} */
  const out = { repository: p.repo, workflow: p.workflow, ref: p.ref, mode: p.mode };
  if (p.capability) out.capability = p.capability;
  if (p.instructions) out.taskInstructions = p.instructions;
  if (p.artifactRef) out.issueArtifactRef = p.artifactRef;
  if (p.contextRepos.length > 0) out.contextRepos = p.contextRepos;
  if (p.prefetchUrls.length > 0) out.prefetchUrls = p.prefetchUrls;
  return out;
}

/** @param {{ payload: Record<string, unknown>; csrf: string; submitBtn: HTMLButtonElement; statusLine: HTMLElement; notify: (msg: string, tone: string, opts?: any) => void }} ctx */
function sendAdHocDispatch(ctx) {
  const repo = String(ctx.payload.repository || "");
  const workflow = String(ctx.payload.workflow || "");
  ctx.submitBtn.disabled = true;
  ctx.statusLine.textContent = `Dispatching ${workflow} on ${repo}…`;
  void apiJson("/api/ad-hoc/dispatch", "POST", ctx.payload, ctx.csrf)
    .then((res) => {
      const data = /** @type {{ workflowRunId?: number; htmlUrl?: string; runUrl?: string }} */ (
        res ?? {}
      );
      window.dispatchEvent(
        new CustomEvent("ac:run-dispatched", {
          detail: {
            repository: repo,
            workflow,
            ref: ctx.payload.ref,
            capability: ctx.payload.capability,
            mode: ctx.payload.mode,
            workflowRunId: data.workflowRunId,
            htmlUrl: data.htmlUrl,
            runUrl: data.runUrl,
          },
        }),
      );
      closeOverlay("ad-hoc-task");
      ctx.notify(
        data.workflowRunId
          ? `Launched ${workflow} (run #${data.workflowRunId}) on ${repo}.`
          : `Launched ${workflow} on ${repo}.`,
        "ok",
        data.htmlUrl ? { url: data.htmlUrl, label: "View run" } : null,
      );
    })
    .catch((err) => {
      ctx.statusLine.textContent = `Dispatch failed: ${errMsg(err)}`;
      ctx.notify(`Cloud task dispatch failed: ${errMsg(err)}`, "danger");
    })
    .finally(() => {
      ctx.submitBtn.disabled = false;
    });
}

/** @param {string} initialRepo */
async function openAdHocTaskModal(initialRepo) {
  const notify = (
    /** @type {string} */ msg,
    /** @type {string} */ tone,
    /** @type {any} */ opts = null,
  ) => modalHooks.showToast?.(msg, tone, opts);
  let session;
  try {
    session = await ensureEntitySession();
  } catch (err) {
    notify(`Could not load session: ${errMsg(err)}`, "danger");
    return;
  }
  const repos = session.repos ?? [];
  if (repos.length === 0) {
    notify(formatClientHilHint("launch cloud tasks"), "warn");
    return;
  }

  let dlg = /** @type {HTMLDialogElement | null} */ (document.getElementById("ad-hoc-task-dialog"));
  if (!dlg) {
    dlg = mk("dialog", "modal ad-hoc-modal");
    dlg.id = "ad-hoc-task-dialog";
    dlg.setAttribute("aria-labelledby", "ad-hoc-modal-title");
    document.body.appendChild(dlg);
  }

  const head = mk("div", "between");
  const title = mk("h2", "", "Run Cloud Task");
  title.id = "ad-hoc-modal-title";
  const closeBtn = mkBtn("× Close", "btn btn-ghost btn-sm", () => closeOverlay("ad-hoc-task"));
  head.append(title, closeBtn);

  const repoSel = mkSel(repos.map((r) => [r, r]));
  if (initialRepo && repos.includes(initialRepo)) repoSel.value = initialRepo;

  const refInput = Object.assign(mk("input", "field-input"), {
    value: "main",
    maxLength: 128,
    placeholder: "main",
  });
  const modeSel = mkSel([
    ["readonly", "Read-only (report artifact)"],
    ["draft-pr", "Draft pull request"],
  ]);

  let selectedCap = "";
  const capGrid = mk("div", "cap-chip-grid");
  capGrid.setAttribute("role", "group");
  capGrid.setAttribute("aria-label", "Canonical capability preset");
  /** @type {HTMLButtonElement[]} */
  const capBtns = [];
  for (const cap of CANONICAL_CAPABILITIES) {
    const chip = mkBtn(cap, "cap-chip", () => {
      selectedCap = selectedCap === cap ? "" : cap;
      for (const b of capBtns)
        b.setAttribute("aria-pressed", String(b.textContent === selectedCap));
    });
    chip.setAttribute("aria-pressed", "false");
    capBtns.push(chip);
    capGrid.appendChild(chip);
  }

  const promptArea = Object.assign(mk("textarea", "field-input ad-hoc-prompt"), {
    maxLength: MAX_PROMPT_CHARS,
    placeholder: "Describe the task instructions, scope, and desired evidence…",
  });
  const counter = mk("span", "muted tnum", `0 / ${MAX_PROMPT_CHARS}`);
  promptArea.addEventListener("input", () => {
    counter.textContent = `${promptArea.value.length} / ${MAX_PROMPT_CHARS}`;
  });

  const artifactRefInput = Object.assign(mk("input", "field-input"), {
    maxLength: 200,
    placeholder: "Optional issue artifact ref (e.g. #42)",
  });

  const ctxSection = buildContextPrefetchSection(repos, () => repoSel.value);
  repoSel.addEventListener("change", () => ctxSection.renderRepoChips());

  const statusLine = mk("p", "muted", "");

  const submitBtn = mkBtn("Launch cloud task", "btn btn-primary", () => {
    const repo = repoSel.value;
    const ref = refInput.value.trim() || "main";
    const instructions = promptArea.value.trim();
    if (!instructions && !selectedCap) {
      statusLine.textContent = "Select a capability chip or enter task instructions.";
      return;
    }
    const ctxData = ctxSection.collect();
    if (!ctxData.ok) {
      statusLine.textContent = ctxData.error;
      return;
    }
    const workflow = resolveAdHocWorkflowName(repo, session.allowedWorkflowsByRepo ?? {});
    const payload = buildAdHocPayload({
      repo,
      workflow,
      ref,
      mode: modeSel.value,
      capability: selectedCap,
      instructions,
      artifactRef: artifactRefInput.value.trim(),
      contextRepos: ctxData.contextRepos,
      prefetchUrls: ctxData.prefetchUrls,
    });
    sendAdHocDispatch({ payload, csrf: session.csrf, submitBtn, statusLine, notify });
  });

  const body = mk("div", "confirm-body stack-md");
  const repoLbl = mk("label", "stack-sm");
  repoLbl.append(mk("span", "muted", "Repository"), repoSel);
  const row2 = mk("div", "hil-row");
  const refLbl = mk("label", "stack-sm");
  refLbl.append(mk("span", "muted", "Git ref"), refInput);
  const modeLbl = mk("label", "stack-sm");
  modeLbl.append(mk("span", "muted", "Execution mode"), modeSel);
  row2.append(refLbl, modeLbl);

  const capSec = mk("div", "stack-sm");
  capSec.append(mk("span", "muted", "Capability preset (optional)"), capGrid);

  const promptHead = mk("div", "between");
  promptHead.append(mk("span", "muted", "Task instructions"), counter);
  const promptSec = mk("label", "stack-sm");
  promptSec.append(promptHead, promptArea);

  const refArtLbl = mk("label", "stack-sm");
  refArtLbl.append(mk("span", "muted", "Issue artifact reference (optional)"), artifactRefInput);

  const footer = mk("div", "confirm-actions");
  footer.append(
    mkBtn("Cancel", "btn btn-secondary", () => closeOverlay("ad-hoc-task")),
    submitBtn,
  );

  body.append(head, repoLbl, row2, capSec, promptSec, refArtLbl, ctxSection.el, statusLine, footer);
  dlg.replaceChildren(body);
  openOverlay({ id: "ad-hoc-task", el: dlg, modal: true });
}

/** @param {{ showToast?: (msg: string, tone: string, opts?: any) => void }} [hooks] */
export function initAdHocModal(hooks = {}) {
  modalHooks = hooks;
  document.addEventListener("click", (ev) => {
    const t = ev.target instanceof Element ? ev.target : null;
    const trigger = t?.closest("[data-open-ad-hoc-modal]");
    if (!(trigger instanceof HTMLElement)) return;
    ev.preventDefault();
    const repo = trigger.dataset.taskRepo || document.body.dataset.scopeRepo || "";
    void openAdHocTaskModal(repo);
  });
}
