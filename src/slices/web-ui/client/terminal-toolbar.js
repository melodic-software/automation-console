import {
  apiJson,
  buildTmuxAttachCommand,
  closeActivePopover,
  errMsg,
  isSafeHttpUrl,
  mk,
  mkBtn,
  openPopover,
  showInlineError,
  showInlineNotice,
} from "./terminal-workspace-helpers.js";

/**
 * @typedef {{
 *   readonly id: string;
 *   readonly tmuxName?: string;
 *   readonly title: string;
 *   readonly state: string;
 *   readonly parked: boolean;
 *   readonly itemId?: string;
 *   readonly itemUrl?: string;
 *   readonly lastErrorOutput?: string;
 * }} ToolbarSessionRec
 * @typedef {{
 *   readonly tmuxSocket: string;
 *   readonly csrf: string;
 *   readonly hostRoot: HTMLElement | null;
 *   readonly openNewModal: () => void;
 *   readonly selectSession: (sid: string | null) => void;
 *   readonly rerender: () => void;
 *   readonly postReload: (url: string, body: unknown, method?: string, errBox?: HTMLElement | null, disposeId?: string) => void;
 * }} ToolbarCallbacks
 */

/**
 * @param {string} cmd
 * @param {HTMLElement | null} container
 */
function copyCommandText(cmd, container) {
  const nav = navigator.clipboard;
  if (nav && typeof nav.writeText === "function") {
    void nav
      .writeText(cmd)
      .then(() => showInlineNotice(container, `Copied: ${cmd}`))
      .catch(() => showInlineNotice(container, `Attach command: ${cmd}`));
    return;
  }
  showInlineNotice(container, `Attach command: ${cmd}`);
}

/** @param {HTMLElement} anchor */
function openDriftPopover(anchor) {
  const pop = openPopover(anchor, [mk("p", "muted", "Checking harness CLI flags…")]);
  void apiJson("/api/harnesses/drift")
    .then((raw) => {
      const report =
        /** @type {{ allInSync?: boolean; harnesses?: readonly { id: string; status: string; missingFlags?: readonly string[] }[] }} */ (
          raw
        );
      if (!pop.isConnected) return;
      const rows = (report.harnesses ?? []).map((h) => {
        const row = mk("div", "ac-term-drift-row");
        const suffix = h.missingFlags?.length ? ` (${h.missingFlags.join(", ")})` : "";
        row.append(mk("span", "", h.id), mk("span", "", `${h.status}${suffix}`));
        return row;
      });
      pop.replaceChildren(
        mk("strong", "", report.allInSync ? "Harnesses in sync" : "Harness flag drift detected"),
        ...rows,
      );
    })
    .catch((e) => showInlineError(pop, errMsg(e)));
}

/**
 * @param {HTMLElement} anchor
 * @param {readonly ToolbarSessionRec[]} historyItems
 * @param {ToolbarCallbacks} cb
 */
function buildHistoryPopover(anchor, historyItems, cb) {
  const pop = openPopover(anchor, []);
  for (const s of historyItems) {
    const row = mk("div", "ac-term-history-row");
    const id = encodeURIComponent(s.id);
    const isRun = s.state === "running";
    const primaryLabel = isRun ? (s.parked ? "Unpark" : "Select") : "Resume";
    row.append(
      mk("span", "", `${s.title} (${s.parked && isRun ? "parked" : s.state})`),
      mkBtn(primaryLabel, "btn btn-ghost btn-sm", () => {
        cb.selectSession(s.id);
        pop.remove();
        if (isRun && s.parked) cb.postReload(`/api/sessions/${id}/unpark`, {});
        else if (isRun) cb.rerender();
        else cb.postReload(`/api/sessions/${id}/resume`, {});
      }),
      mkBtn("Delete", "btn btn-ghost btn-sm", () =>
        cb.postReload(`/api/sessions/${id}`, undefined, "DELETE", pop, s.id),
      ),
    );
    pop.appendChild(row);
  }
  pop.appendChild(
    mkBtn("Clear finished", "btn btn-ghost btn-sm", () =>
      cb.postReload("/api/sessions/cleanup", { mode: "purge-finished" }, "POST", pop),
    ),
  );
}

/**
 * @param {HTMLElement} bar
 * @param {ToolbarSessionRec} active
 * @param {ToolbarCallbacks} cb
 */
function appendActiveControls(bar, active, cb) {
  if (active.itemId && isSafeHttpUrl(active.itemUrl)) {
    bar.appendChild(
      Object.assign(mk("a", "btn btn-ghost btn-sm", "View item"), {
        href: active.itemUrl,
        target: "_blank",
        rel: "noopener noreferrer",
      }),
    );
  }
  const id = encodeURIComponent(active.id);
  const ren = mkBtn("Rename", "btn btn-ghost btn-sm", () => {
    const inp = Object.assign(mk("input"), { value: active.title });
    const pop = openPopover(ren, [inp]);
    pop.appendChild(
      mkBtn("Save", "btn btn-primary btn-sm", () =>
        cb.postReload(`/api/sessions/${id}`, { title: inp.value.trim() }, "PATCH", pop),
      ),
    );
  });
  bar.appendChild(ren);
  if (active.state === "running") {
    bar.append(
      mkBtn("Park", "btn btn-ghost btn-sm", () => {
        cb.selectSession(null);
        cb.postReload(`/api/sessions/${id}/park`, {});
      }),
      mkBtn("Interrupt", "btn btn-ghost btn-sm", () => {
        void apiJson(`/api/sessions/${id}/interrupt`, "POST", {}, cb.csrf)
          .then(() => showInlineNotice(cb.hostRoot, "Sent Ctrl+C interrupt."))
          .catch((e) => showInlineError(cb.hostRoot, errMsg(e)));
      }),
    );
  }
  if (active.tmuxName) {
    const cmd = buildTmuxAttachCommand(cb.tmuxSocket, active.tmuxName);
    bar.appendChild(
      mkBtn("Copy cmd", "btn btn-ghost btn-sm", () => copyCommandText(cmd, cb.hostRoot)),
    );
  }
  const stp = mkBtn("Stop", "btn btn-ghost btn-sm", () => {
    const pop = openPopover(stp, [mk("span", "", "Stop and keep in History?")]);
    pop.append(
      mkBtn("Cancel", "btn btn-ghost btn-sm", closeActivePopover),
      mkBtn("Stop session", "btn btn-danger btn-sm", () =>
        cb.postReload(`/api/sessions/${id}/stop`, {}, "POST", pop, active.id),
      ),
    );
  });
  const del = mkBtn("Delete", "btn btn-ghost btn-sm", () => {
    const pop = openPopover(del, [mk("span", "", "Permanently delete this session?")]);
    pop.append(
      mkBtn("Cancel", "btn btn-ghost btn-sm", closeActivePopover),
      mkBtn("Delete session", "btn btn-danger btn-sm", () =>
        cb.postReload(`/api/sessions/${id}`, undefined, "DELETE", pop, active.id),
      ),
    );
  });
  bar.append(stp, del);
}

/**
 * @param {ToolbarSessionRec | null} active
 * @param {readonly ToolbarSessionRec[]} historyItems
 * @param {ToolbarCallbacks} cb
 * @returns {HTMLDivElement}
 */
export function buildTerminalToolbar(active, historyItems, cb) {
  const bar = mk("div", "ac-term-toolbar");
  bar.appendChild(mkBtn("+ New session", "btn btn-primary btn-sm", cb.openNewModal));
  if (active) appendActiveControls(bar, active, cb);
  const hist = mkBtn(`History (${historyItems.length})`, "btn btn-ghost btn-sm", () =>
    buildHistoryPopover(hist, historyItems, cb),
  );
  const drift = mkBtn("Drift", "btn btn-ghost btn-sm", () => openDriftPopover(drift));
  bar.append(hist, drift);
  return bar;
}
