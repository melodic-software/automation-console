import { createWorkspacePicker, matchRepoLocationPath } from "./terminal-fs-picker.js";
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
 * @typedef {{
 *   readonly id: string;
 *   readonly type: "toggle" | "select" | "text";
 *   readonly label: string;
 *   readonly placeholder?: string;
 *   readonly danger?: boolean;
 *   readonly choices?: readonly { readonly value: string; readonly label: string }[];
 * }} HarnessOptionDef
 * @typedef {{
 *   readonly id: string;
 *   readonly label: string;
 *   readonly available: boolean;
 *   readonly supportsPluginProfiles?: boolean;
 *   readonly environments?: readonly { readonly id: string; readonly label: string; readonly available: boolean }[];
 *   readonly options?: readonly HarnessOptionDef[];
 * }} HarnessDescriptorLike
 * @typedef {{
 *   readonly id: string;
 *   readonly title: string;
 *   readonly description?: string;
 *   readonly defaultHarness?: string;
 *   readonly promptTemplate?: string;
 * }} PlaybookLike
 * @typedef {{
 *   readonly repo?: string;
 *   readonly itemId?: string;
 *   readonly itemTitle?: string;
 *   readonly itemUrl?: string;
 *   readonly cwd?: string;
 *   readonly harnessId?: string;
 *   readonly title?: string;
 *   readonly initialPrompt?: string;
 * }} SessionPrefill
 */

/**
 * @param {readonly HarnessOptionDef[]} defs
 * @param {HTMLElement} wrap
 * @param {Map<string, HTMLInputElement | HTMLSelectElement>} controls
 */
function renderHarnessOptions(defs, wrap, controls) {
  wrap.replaceChildren();
  controls.clear();
  for (const def of defs) {
    if (def.type === "toggle") {
      const box = Object.assign(mk("input"), { type: "checkbox" });
      const row = mk(
        "label",
        def.danger ? "ac-term-opt-row ac-term-opt-danger" : "ac-term-opt-row",
      );
      row.append(box, mk("span", "", def.label));
      wrap.appendChild(row);
      controls.set(def.id, box);
      continue;
    }
    if (def.type === "select") {
      const pairs = (def.choices ?? []).map(
        (c) => /** @type {readonly [string, string]} */ ([c.value, c.label]),
      );
      const sel = mkSel(pairs);
      wrap.appendChild(mkField(def.label, sel));
      controls.set(def.id, sel);
      continue;
    }
    const inp = Object.assign(mk("input"), { placeholder: def.placeholder || "" });
    wrap.appendChild(mkField(def.label, inp));
    controls.set(def.id, inp);
  }
}

/**
 * @param {ReadonlyMap<string, HTMLInputElement | HTMLSelectElement>} controls
 * @returns {Record<string, string | boolean>}
 */
function collectHarnessOptionValues(controls) {
  /** @type {Record<string, string | boolean>} */
  const out = {};
  for (const [id, el] of controls) {
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      if (el.checked) out[id] = true;
    } else if (el.value.trim()) {
      out[id] = el.value.trim();
    }
  }
  return out;
}

/**
 * @param {HTMLSelectElement} sel
 * @param {readonly { readonly id: string; readonly label?: string }[]} profiles
 */
function fillProfileSelect(sel, profiles) {
  const prev = sel.value;
  sel.replaceChildren();
  sel.appendChild(Object.assign(mk("option", "", "Default plugin profile"), { value: "" }));
  for (const p of profiles) {
    sel.appendChild(Object.assign(mk("option", "", p.label || p.id), { value: p.id }));
  }
  if (profiles.some((p) => p.id === prev)) sel.value = prev;
}

/**
 * @param {HTMLSelectElement} envSel
 * @param {HarnessDescriptorLike | undefined} harness
 */
function syncEnvironmentOptions(envSel, harness) {
  const prev = envSel.value;
  envSel.replaceChildren();
  const envs = harness?.environments
    ? harness.environments.filter((e) => e.available)
    : [
        { id: "wsl", label: "WSL", available: true },
        { id: "windows", label: "Windows", available: true },
      ];
  for (const env of envs) {
    envSel.appendChild(Object.assign(mk("option", "", env.label || env.id), { value: env.id }));
  }
  if (envs.some((e) => e.id === prev)) envSel.value = prev;
  else if (envs[0]) envSel.value = envs[0].id;
  envSel.disabled = envs.length === 0;
}

/**
 * @param {{
 *   readonly harnessId: string;
 *   readonly environment: string;
 *   readonly options: Record<string, string | boolean>;
 *   readonly profileId: string;
 *   readonly cwd: string;
 *   readonly title: string;
 *   readonly initialPrompt: string;
 *   readonly playbookId: string;
 *   readonly prefill: SessionPrefill;
 * }} raw
 */
function buildSessionCreatePayload(raw) {
  /** @type {Record<string, unknown>} */
  const body = {
    harnessId: raw.harnessId || "shell",
    environment: raw.environment || "wsl",
  };
  if (Object.keys(raw.options).length > 0) body.options = raw.options;
  /** @type {readonly [string, string | undefined][]} */
  const textFields = [
    ["profileId", raw.profileId],
    ["cwd", raw.cwd],
    ["title", raw.title],
    ["initialPrompt", raw.initialPrompt],
    ["playbookId", raw.playbookId],
    ["repo", raw.prefill.repo],
    ["itemId", raw.prefill.itemId],
    ["itemTitle", raw.prefill.itemTitle],
    ["itemUrl", raw.prefill.itemUrl],
  ];
  for (const [key, val] of textFields) {
    if (val) body[key] = val;
  }
  return body;
}

/**
 * @param {{
 *   readonly harnesses: readonly HarnessDescriptorLike[];
 *   readonly pluginProfiles: readonly { readonly id: string; readonly label?: string }[];
 *   readonly csrf: string;
 *   readonly prefill?: SessionPrefill;
 *   readonly locations?: import("./terminal-fs-picker.js").LocationsData;
 *   readonly playbooks?: readonly PlaybookLike[];
 *   readonly onCreated: (sessionId: string) => Promise<void> | void;
 * }} opts
 * @returns {HTMLDivElement}
 */
export function openNewSessionModal(opts) {
  const form = mk("form", "ac-term-modal-form");
  const backdrop = openModalShell(form);
  const availHarnesses = opts.harnesses.filter((x) => x.available);
  const prefill = opts.prefill ?? {};
  const hSel = mkSel(availHarnesses.map((h) => [h.id, h.label]));
  hSel.value =
    prefill.harnessId && availHarnesses.some((h) => h.id === prefill.harnessId)
      ? prefill.harnessId
      : (availHarnesses[0]?.id ?? "");
  const eSel = mkSel([]);
  const pSel = mkSel([]);
  fillProfileSelect(pSel, opts.pluginProfiles);
  const profileField = mkField("Plugin profile", pSel);
  const pbSel = mkSel([["", "No playbook"]]);
  const promptIn = Object.assign(mk("textarea"), {
    value: prefill.initialPrompt || "",
    placeholder: "Optional initial prompt or command",
  });
  const titleIn = Object.assign(mk("input"), {
    value: prefill.title || "",
    placeholder: "Optional session title",
  });
  const optWrap = mk("div", "stack-sm");
  /** @type {Map<string, HTMLInputElement | HTMLSelectElement>} */
  const optControls = new Map();
  /** @type {readonly PlaybookLike[]} */
  let playbooks = opts.playbooks ?? [];
  let selectedPlaybookId = "";

  /** @param {string} cwd */
  const refreshProfiles = (cwd) => {
    const h = availHarnesses.find((x) => x.id === hSel.value);
    if (!h?.supportsPluginProfiles || opts.harnesses.length === 0) return;
    const q = cwd ? `?projectDir=${encodeURIComponent(cwd)}` : "";
    void apiJson(`/api/plugin-profiles${q}`)
      .then((res) => {
        const list = /** @type {{ profiles?: readonly { id: string; label?: string }[] }} */ (res)
          ?.profiles;
        if (Array.isArray(list) && backdrop.isConnected) fillProfileSelect(pSel, list);
      })
      .catch(() => void 0);
  };

  const picker = createWorkspacePicker({
    initialCwd: prefill.cwd || "",
    onCwdChange: (cwd) => refreshProfiles(cwd),
  });

  const syncSelectedHarness = () => {
    const h = availHarnesses.find((x) => x.id === hSel.value);
    syncEnvironmentOptions(eSel, h);
    profileField.hidden =
      typeof h?.supportsPluginProfiles === "boolean" && !h.supportsPluginProfiles;
    renderHarnessOptions(h?.options ?? [], optWrap, optControls);
    if (h?.supportsPluginProfiles && picker.getCwd()) refreshProfiles(picker.getCwd());
  };
  hSel.addEventListener("change", syncSelectedHarness);
  syncSelectedHarness();

  /** @param {readonly PlaybookLike[]} list */
  const populatePlaybooks = (list) => {
    playbooks = list;
    pbSel.replaceChildren(Object.assign(mk("option", "", "No playbook"), { value: "" }));
    for (const pb of playbooks) {
      pbSel.appendChild(Object.assign(mk("option", "", pb.title), { value: pb.id }));
    }
  };
  pbSel.addEventListener("change", () => {
    selectedPlaybookId = pbSel.value;
    const pb = playbooks.find((x) => x.id === selectedPlaybookId);
    if (!pb) return;
    if (pb.promptTemplate) promptIn.value = pb.promptTemplate;
    if (!titleIn.value.trim()) titleIn.value = pb.title;
    if (pb.defaultHarness && availHarnesses.some((h) => h.id === pb.defaultHarness)) {
      hSel.value = pb.defaultHarness;
      syncSelectedHarness();
    }
  });
  if (playbooks.length > 0) populatePlaybooks(playbooks);

  /** @param {import("./terminal-fs-picker.js").LocationsData | null | undefined} loc */
  const applyLocationsData = (loc) => {
    if (!loc || !backdrop.isConnected) return;
    picker.applyLocations(loc);
    if (!picker.getCwd() && prefill.repo) {
      const matched = matchRepoLocationPath(loc, prefill.repo);
      if (matched) picker.setCwd(matched);
    }
  };
  if (opts.locations) applyLocationsData(opts.locations);
  else if (opts.harnesses.length > 0) {
    void apiJson("/api/locations")
      .then((loc) => applyLocationsData(loc))
      .catch(() => void 0);
  }
  if (!opts.playbooks && opts.harnesses.length > 0) {
    void apiJson("/api/playbooks")
      .then((res) => {
        const list = /** @type {{ playbooks?: readonly PlaybookLike[] }} */ (res)?.playbooks;
        if (Array.isArray(list) && backdrop.isConnected) populatePlaybooks(list);
      })
      .catch(() => void 0);
  }

  const details = mk("details", "ac-term-options-details");
  details.append(
    mk("summary", "", "Startup options & details"),
    mkField("Session title", titleIn),
    optWrap,
  );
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
    mkField("Playbook", pbSel),
    profileField,
    mkField("Workspace directory", picker.element),
    mkField("Initial prompt", promptIn),
    details,
    actions,
  );
  form.onsubmit = (ev) => {
    ev.preventDefault();
    submitBtn.disabled = true;
    const body = buildSessionCreatePayload({
      harnessId: hSel.value,
      environment: eSel.value,
      options: collectHarnessOptionValues(optControls),
      profileId: profileField.hidden ? "" : pSel.value,
      cwd: picker.getCwd(),
      title: titleIn.value.trim(),
      initialPrompt: promptIn.value.trim(),
      playbookId: selectedPlaybookId,
      prefill,
    });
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
