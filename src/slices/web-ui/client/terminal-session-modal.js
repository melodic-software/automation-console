import {
  apiJson,
  errMsg,
  mk,
  mkBtn,
  mkField,
  mkSel,
  openModalShell,
  showInlineError,
} from "./terminal-workspace-helpers.js";

/**
 * @param {{
 *   readonly harnesses: readonly { id: string; label: string; available: boolean }[];
 *   readonly pluginProfiles: readonly { id: string }[];
 *   readonly csrf: string;
 *   readonly onCreated: (sessionId: string) => Promise<void> | void;
 * }} opts
 * @returns {HTMLDivElement}
 */
export function openNewSessionModal(opts) {
  const form = mk("form", "ac-term-modal-form");
  const backdrop = openModalShell(form);
  const hSel = mkSel(opts.harnesses.filter((x) => x.available).map((h) => [h.id, h.label]));
  const eSel = mkSel([
    ["wsl", "WSL"],
    ["windows", "Windows"],
  ]);
  const pSel = mkSel([
    ["", "Default plugin profile"],
    ...opts.pluginProfiles.map((p) => /** @type {[string, string]} */ ([p.id, p.id])),
  ]);
  const cwdIn = Object.assign(mk("input"), { placeholder: "Workspace directory" });
  const titleIn = Object.assign(mk("input"), { placeholder: "Optional session title" });
  const details = mk("details", "ac-term-options-details");
  details.append(mk("summary", "", "Startup options & details"), mkField("Session title", titleIn));
  const actions = mk("div", "ac-modal-actions");
  const submitBtn = Object.assign(mk("button", "btn btn-primary", "Start terminal"), {
    type: "submit",
  });
  actions.append(
    mkBtn("Cancel", "btn btn-ghost", () => backdrop.remove()),
    submitBtn,
  );
  form.append(
    mk("h3", "", "New terminal session"),
    mkField("Harness", hSel),
    mkField("Environment", eSel),
    mkField("Plugin profile", pSel),
    mkField("Workspace directory", cwdIn),
    details,
    actions,
  );
  form.onsubmit = (ev) => {
    ev.preventDefault();
    submitBtn.disabled = true;
    const body = {
      harnessId: hSel.value || "shell",
      environment: eSel.value || "wsl",
      ...(pSel.value ? { profileId: pSel.value } : {}),
      ...(cwdIn.value.trim() ? { cwd: cwdIn.value.trim() } : {}),
      ...(titleIn.value.trim() ? { title: titleIn.value.trim() } : {}),
    };
    void apiJson("/api/sessions", "POST", body, opts.csrf)
      .then((res) => {
        const sid = /** @type {{ session?: { id?: string } }} */ (res)?.session?.id ?? "";
        backdrop.remove();
        return opts.onCreated(sid);
      })
      .catch((e) => showInlineError(form, errMsg(e)))
      .finally(() => {
        submitBtn.disabled = false;
      });
  };
  return backdrop;
}
