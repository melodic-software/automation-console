import { ensureEntitySession } from "./entity-issue-modals.js";
import { closeOverlay, openOverlay } from "./overlays.js";
import { apiJson, errMsg, mk, mkBtn, mkSel } from "./terminal-workspace-helpers.js";

const CANONICAL_CAPABILITIES = [
  "simplify-code",
  "tidy-code",
  "scan-architecture",
  "doc-ablation",
  "retro-audit",
  "perf-hill-climb",
];
const MAX_PROMPT_CHARS = 8000;

/** @type {{ showToast?: (msg: string, tone: string, opts?: any) => void }} */
let modalHooks = {};

/** @param {string} repo @param {Record<string, readonly string[]>} byRepo */
function resolveAdHocWorkflowName(repo, byRepo) {
  const list = Array.isArray(byRepo[repo]) ? byRepo[repo] : [];
  if (list.includes("on-ad-hoc-agent.yml")) return "on-ad-hoc-agent.yml";
  if (list.includes("ad-hoc-agent.yml")) return "ad-hoc-agent.yml";
  return "ad-hoc-agent.yml";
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
    notify("Start the console with --hil-repo to launch cloud tasks.", "warn");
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

  const statusLine = mk("p", "muted", "");

  const submitBtn = mkBtn("Launch cloud task", "btn btn-primary", () => {
    const repo = repoSel.value;
    const ref = refInput.value.trim() || "main";
    const instructions = promptArea.value.trim();
    if (!instructions && !selectedCap) {
      statusLine.textContent = "Select a capability chip or enter task instructions.";
      return;
    }
    const workflow = resolveAdHocWorkflowName(repo, session.allowedWorkflowsByRepo ?? {});
    /** @type {Record<string, string>} */
    const inputs = { mode: modeSel.value };
    if (selectedCap) inputs.capability = selectedCap;
    if (instructions) inputs.task_instructions = instructions;
    if (artifactRefInput.value.trim()) inputs.issue_artifact_ref = artifactRefInput.value.trim();

    submitBtn.disabled = true;
    statusLine.textContent = `Dispatching ${workflow} on ${repo}…`;
    void apiJson(
      "/api/hil/dispatch",
      "POST",
      { repository: repo, workflow, ref, inputs },
      session.csrf,
    )
      .then((res) => {
        const data = /** @type {{ workflowRunId?: number; htmlUrl?: string; runUrl?: string }} */ (
          res ?? {}
        );
        window.dispatchEvent(
          new CustomEvent("ac:run-dispatched", {
            detail: {
              repository: repo,
              workflow,
              ref,
              capability: selectedCap || undefined,
              mode: modeSel.value,
              workflowRunId: data.workflowRunId,
              htmlUrl: data.htmlUrl,
              runUrl: data.runUrl,
            },
          }),
        );
        closeOverlay("ad-hoc-task");
        notify(
          data.workflowRunId
            ? `Launched ${workflow} (run #${data.workflowRunId}) on ${repo}.`
            : `Launched ${workflow} on ${repo}.`,
          "ok",
          data.htmlUrl ? { url: data.htmlUrl, label: "View run" } : null,
        );
      })
      .catch((err) => {
        statusLine.textContent = `Dispatch failed: ${errMsg(err)}`;
        notify(`Cloud task dispatch failed: ${errMsg(err)}`, "danger");
      })
      .finally(() => {
        submitBtn.disabled = false;
      });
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

  body.append(head, repoLbl, row2, capSec, promptSec, refArtLbl, statusLine, footer);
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
