import { apiJson, errMsg, mk, mkBtn } from "./terminal-workspace-helpers.js";

const VIDEO_EXT_RE = /\.(?:mp4|webm)$/iu;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/iu;
const DOC_EXT_RE = /\.(?:md|json|txt|log)$/iu;
const RUN_URL_RE = /\/actions\/runs\/(\d{1,20})/u;
const SAFE_LINK_RE = /^https?:\/\//iu;
const UNDO_WINDOW_MS = 5000;

/** @param {string} line @param {HTMLElement} target */
function appendInlineMarkdown(line, target) {
  const tokenRe = /`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*/gu;
  let last = 0;
  for (const m of line.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    if (idx > last) target.appendChild(document.createTextNode(line.slice(last, idx)));
    if (m[1]) {
      target.appendChild(mk("code", "", m[1]));
    } else if (m[2] && m[3] && SAFE_LINK_RE.test(m[3])) {
      const a = mk("a", "", m[2]);
      a.href = m[3];
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      target.appendChild(a);
    } else if (m[4]) {
      target.appendChild(mk("strong", "", m[4]));
    }
    last = idx + m[0].length;
  }
  if (last < line.length) target.appendChild(document.createTextNode(line.slice(last)));
}

/** @param {string} trimmed @param {HTMLElement} wrap @param {{ list: HTMLUListElement | null }} st */
function appendMarkdownBlock(trimmed, wrap, st) {
  const flush = () => {
    if (!st.list) return;
    wrap.appendChild(st.list);
    st.list = null;
  };
  if (!trimmed) return flush();
  const heading = /^(#{1,4})\s+(.+)$/u.exec(trimmed);
  if (heading?.[1] && heading[2]) {
    flush();
    const h = mk(heading[1].length <= 2 ? "h3" : "h4", "");
    appendInlineMarkdown(heading[2], h);
    wrap.appendChild(h);
    return;
  }
  const bullet = /^[-*]\s+(.+)$/u.exec(trimmed);
  if (bullet?.[1]) {
    if (!st.list) st.list = mk("ul", "");
    const li = mk("li", "");
    appendInlineMarkdown(bullet[1], li);
    st.list.appendChild(li);
    return;
  }
  flush();
  const p = mk("p", "");
  appendInlineMarkdown(trimmed, p);
  wrap.appendChild(p);
}

/** @param {string} text */
export function renderSafeMarkdown(text) {
  const wrap = mk("div", "md-render");
  const st = { list: /** @type {HTMLUListElement | null} */ (null) };
  /** @type {string[] | null} */
  let codeLines = null;
  for (const line of String(text ?? "")
    .replace(/\r\n?/gu, "\n")
    .split("\n")) {
    if (line.trim().startsWith("```")) {
      if (st.list) {
        wrap.appendChild(st.list);
        st.list = null;
      }
      if (codeLines === null) {
        codeLines = [];
      } else {
        const pre = mk("pre", "");
        pre.appendChild(mk("code", "", codeLines.join("\n")));
        wrap.appendChild(pre);
        codeLines = null;
      }
      continue;
    }
    if (codeLines === null) appendMarkdownBlock(line.trim(), wrap, st);
    else codeLines.push(line);
  }
  if (st.list) wrap.appendChild(st.list);
  if (codeLines !== null) {
    const pre = mk("pre", "");
    pre.appendChild(mk("code", "", codeLines.join("\n")));
    wrap.appendChild(pre);
  }
  return wrap;
}

/** @param {any} entity @param {string} fallbackRunId */
export function collectEntityRunIds(entity, fallbackRunId) {
  /** @type {Set<string>} */
  const ids = new Set();
  if (/^\d{1,20}$/u.test(String(fallbackRunId || "").trim())) {
    ids.add(String(fallbackRunId).trim());
  }
  for (const c of Array.isArray(entity?.checks) ? entity.checks : []) {
    const url = String(c?.detailsUrl || c?.targetUrl || c?.html_url || "");
    const m = RUN_URL_RE.exec(url);
    if (m?.[1]) ids.add(m[1]);
  }
  return Array.from(ids).slice(0, 4);
}

/** @param {string} repo @param {string} runId @param {any} art @param {string} csrf */
function buildMediaArtifactCard(repo, runId, art, csrf) {
  const card = mk("div", "evidence-card");
  const name = String(art?.name || `artifact-${art?.id}`);
  const sizeKb = `${Math.max(1, Math.round(Number(art?.sizeInBytes || 0) / 1024))} KB`;
  const head = mk("div", "evidence-card-head");
  head.append(mk("strong", "mono", name), mk("span", "muted tnum", sizeKb));
  card.appendChild(head);

  const mediaUrl = `/api/runs/${encodeURIComponent(repo)}/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(String(art.id))}/media`;
  if (VIDEO_EXT_RE.test(name) || /video|recording|demo/iu.test(name)) {
    const video = mk("video", "evidence-video");
    video.controls = true;
    video.preload = "none";
    video.src = mediaUrl;
    card.appendChild(video);
    return card;
  }
  if (IMAGE_EXT_RE.test(name) || /screenshot|screen|image|capture/iu.test(name)) {
    const img = mk("img", "evidence-thumb");
    img.loading = "lazy";
    img.alt = name;
    img.src = mediaUrl;
    card.appendChild(img);
    return card;
  }
  const previewWrap = mk("div", "stack-sm");
  const loadBtn = mkBtn("Preview report / JSON", "btn btn-ghost btn-sm", () => {
    loadBtn.disabled = true;
    const entryHint = DOC_EXT_RE.test(name) ? `?entry=${encodeURIComponent(name)}` : "";
    void fetch(`${mediaUrl}${entryHint}`, {
      credentials: "same-origin",
      headers: csrf ? { "X-Console-Token": csrf } : {},
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.text();
      })
      .then((text) => {
        previewWrap.replaceChildren(mk("pre", "evidence-doc-pre", text.slice(0, 12_000)));
      })
      .catch((err) => {
        loadBtn.disabled = false;
        previewWrap.replaceChildren(
          loadBtn,
          mk("p", "muted", `Preview unavailable: ${errMsg(err)}`),
        );
      });
  });
  previewWrap.appendChild(loadBtn);
  card.appendChild(previewWrap);
  return card;
}

/** @param {string} repo @param {string} runId @param {string} csrf */
async function fetchUnexpiredArtifacts(repo, runId, csrf) {
  try {
    const res = /** @type {{ artifacts?: any[] }} */ (
      await apiJson(
        `/api/runs/${encodeURIComponent(repo)}/${encodeURIComponent(runId)}/artifacts`,
        "GET",
        undefined,
        csrf,
      )
    );
    return (Array.isArray(res?.artifacts) ? res.artifacts : [])
      .filter((art) => !art?.expired)
      .map((art) => ({ runId, art }));
  } catch {
    return [];
  }
}

/** @param {HTMLElement} host @param {string} repo @param {readonly string[]} runIds @param {string} csrf */
export async function hydrateEvidenceGallery(host, repo, runIds, csrf) {
  if (!repo || runIds.length === 0) {
    host.replaceChildren(
      mk("p", "muted", "No workflow run media artifacts linked to this item yet."),
    );
    return;
  }
  host.replaceChildren(mk("p", "muted", "Loading run evidence artifacts…"));
  const found = (
    await Promise.all(runIds.map((id) => fetchUnexpiredArtifacts(repo, id, csrf)))
  ).flat();
  if (!host.isConnected) return;
  if (found.length === 0) {
    host.replaceChildren(
      mk("p", "muted", "No unexpired video, screenshot, or report artifacts found."),
    );
    return;
  }
  const grid = mk("div", "evidence-media-grid");
  for (const { runId, art } of found.slice(0, 8)) {
    grid.appendChild(buildMediaArtifactCard(repo, runId, art, csrf));
  }
  host.replaceChildren(grid);
}

/** @param {string} line */
function diffLineClass(line) {
  if (line.startsWith("+")) return "diff-line diff-line-add";
  if (line.startsWith("-")) return "diff-line diff-line-del";
  return line.startsWith("@@") ? "diff-line diff-line-hunk" : "diff-line";
}

/** @param {any} f */
function buildDiffFileDetails(f) {
  const det = mk("details", "diff-file");
  const sum = mk("summary", "");
  sum.append(
    mk("span", "", String(f?.path || f?.filename || "file")),
    mk("span", "muted tnum", `+${Number(f?.additions || 0)} / -${Number(f?.deletions || 0)}`),
  );
  det.appendChild(sum);
  if (typeof f?.patch === "string" && f.patch.trim()) {
    const pre = mk("pre", "diff-patch");
    for (const line of f.patch.split("\n").slice(0, 200)) {
      pre.appendChild(mk("span", diffLineClass(line), line));
    }
    det.appendChild(pre);
  } else {
    det.appendChild(mk("p", "muted", "Patch diff available on GitHub."));
  }
  return det;
}

/** @param {readonly any[]} diffFiles */
export function buildDiffFilesPanel(diffFiles) {
  const wrap = mk("div", "stack-sm");
  if (!Array.isArray(diffFiles) || diffFiles.length === 0) {
    wrap.appendChild(mk("p", "muted", "No changed files reported for this item."));
    return wrap;
  }
  const adds = diffFiles.reduce((n, f) => n + Number(f?.additions || 0), 0);
  const dels = diffFiles.reduce((n, f) => n + Number(f?.deletions || 0), 0);
  const summary = mk("div", "diff-summary tnum");
  summary.append(
    mk("strong", "", `${diffFiles.length} files changed`),
    mk("span", "diff-line-add", `+${adds}`),
    mk("span", "diff-line-del", `-${dels}`),
  );
  wrap.appendChild(summary);
  for (const f of diffFiles.slice(0, 40)) wrap.appendChild(buildDiffFileDetails(f));
  return wrap;
}

/**
 * @param {HTMLElement} dock
 * @param {any} entity
 * @param {string} csrf
 * @param {(msg: string, tone: string, opts?: any) => void} notify
 */
export function renderDecisionDock(dock, entity, csrf, notify) {
  const cp = entity?.handoffCheckpoint;
  const hasHumanGate =
    Boolean(cp) ||
    entity?.workStatus === "needs-human" ||
    (Array.isArray(entity?.labels) &&
      entity.labels.some((/** @type {any} */ l) => l?.role === "human-gate"));
  const hilEnabled = document.body.dataset.hilEnabled === "true";
  if (!hasHumanGate || !hilEnabled || !entity?.repository || !entity?.number) {
    dock.hidden = true;
    dock.replaceChildren();
    return;
  }
  const targetKind = entity.kind === "issue" ? "issue" : "pull_request";
  const repo = String(entity.repository);
  const num = Number(entity.number);
  const checkpointId = typeof cp?.checkpointId === "string" ? cp.checkpointId : undefined;

  /** @param {string} decision @param {string} [comment] */
  const sendDecision = async (decision, comment) => {
    try {
      await apiJson(
        "/api/hil/async-resume",
        "POST",
        {
          repository: repo,
          targetKind,
          targetNumber: num,
          decision,
          ...(checkpointId ? { checkpointId } : {}),
          ...(comment ? { comment } : {}),
        },
        csrf,
      );
      notify(`Submitted "${decision}" decision on ${repo}#${num}.`, "ok");
    } catch (err) {
      notify(`Decision failed: ${errMsg(err)}`, "danger");
    }
  };

  dock.hidden = false;
  const head = mk("div", "decision-dock-head");
  const cpLabel = cp?.phase
    ? `Checkpoint: ${cp.phase}${cp.requestedAction ? ` · ${cp.requestedAction}` : ""}`
    : "Human decision checkpoint";
  head.append(mk("strong", "", cpLabel), mk("span", "mono muted", `${repo}#${num}`));

  const noteWrap = mk("div", "stack-sm");
  noteWrap.hidden = true;
  const noteInput = Object.assign(mk("textarea", "field-input decision-note-area"), {
    maxLength: 2000,
    placeholder: "Add revision guidance for the agent…",
  });
  const sendReviseBtn = mkBtn("Submit revision", "btn btn-primary btn-sm", () => {
    const note = noteInput.value.trim();
    if (!note) {
      notify("Enter a revision note before submitting.", "warn");
      return;
    }
    sendReviseBtn.disabled = true;
    void sendDecision("revise", note).finally(() => {
      sendReviseBtn.disabled = false;
      noteWrap.hidden = true;
      noteInput.value = "";
    });
  });
  noteWrap.append(noteInput, sendReviseBtn);

  const actions = mk("div", "decision-dock-actions");
  const approveBtn = mkBtn("Approve", "btn btn-primary btn-sm", () => {
    approveBtn.disabled = true;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      void sendDecision("approve").finally(() => {
        approveBtn.disabled = false;
      });
    }, UNDO_WINDOW_MS);
    notify(`Approving ${repo}#${num} in 5s…`, "ok", {
      durationMs: UNDO_WINDOW_MS + 500,
      action: {
        label: "Undo",
        onClick: () => {
          cancelled = true;
          window.clearTimeout(timer);
          approveBtn.disabled = false;
          notify("Approval cancelled.", "info");
        },
      },
    });
  });

  const reviseBtn = mkBtn("Revise…", "btn btn-secondary btn-sm", () => {
    noteWrap.hidden = !noteWrap.hidden;
    if (!noteWrap.hidden) noteInput.focus();
  });

  const overflow = mk("details", "decision-overflow");
  const overflowSum = mk("summary", "btn btn-ghost btn-sm", "More ▾");
  const overflowMenu = mk("div", "decision-overflow-menu");
  const extraDecisions = /** @type {const} */ ([
    ["continue", "Continue"],
    ["defer", "Defer"],
    ["reject", "Reject"],
  ]);
  for (const [dec, label] of extraDecisions) {
    overflowMenu.appendChild(
      mkBtn(label, "btn btn-ghost btn-sm", () => {
        overflow.open = false;
        void sendDecision(dec);
      }),
    );
  }
  overflow.append(overflowSum, overflowMenu);

  actions.append(approveBtn, reviseBtn, overflow);
  dock.replaceChildren(head, actions, noteWrap);
}
