export { renderDecisionDock } from "./entity-decision-dock.js";

import { apiJson, errMsg, mk, mkBtn } from "./terminal-workspace-helpers.js";

const VIDEO_EXT_RE = /\.(?:mp4|webm)$/iu;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp)$/iu;
const DOC_EXT_RE = /\.(?:md|json|txt|log)$/iu;
const RUN_URL_RE = /\/actions\/runs\/(\d{1,20})/u;
const SAFE_LINK_RE = /^https?:\/\//iu;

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
  const ids = new Set();
  const fb = String(fallbackRunId || "").trim();
  if (/^\d{1,20}$/u.test(fb)) ids.add(fb);
  for (const c of Array.isArray(entity?.checks) ? entity.checks : []) {
    const m = RUN_URL_RE.exec(String(c?.detailsUrl || c?.targetUrl || c?.html_url || ""));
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
    const items = (Array.isArray(res?.artifacts) ? res.artifacts : [])
      .filter((art) => !art?.expired)
      .map((art) => ({ runId, art }));
    return { ok: true, items, error: "" };
  } catch (err) {
    return { ok: false, items: [], error: errMsg(err) };
  }
}

/** @param {HTMLElement} host @param {string} repo @param {readonly string[]} runIds @param {string} csrf */
export async function hydrateEvidenceGallery(host, repo, runIds, csrf) {
  if (!repo || runIds.length === 0) {
    host.setAttribute("aria-busy", "false");
    host.replaceChildren(
      mk("p", "muted", "No workflow run media artifacts linked to this item yet."),
    );
    return;
  }
  host.setAttribute("aria-busy", "true");
  const skel = mk("div", "skeleton-stack");
  skel.append(mk("div", "skeleton-line"), mk("div", "skeleton-line"));
  host.replaceChildren(skel);
  const results = await Promise.all(runIds.map((id) => fetchUnexpiredArtifacts(repo, id, csrf)));
  if (!host.isConnected) return;
  host.setAttribute("aria-busy", "false");
  const failed = results.filter((r) => !r.ok);
  const found = results.flatMap((r) => r.items);
  if (found.length === 0 && failed.length > 0) {
    const errWrap = mk("div", "stack-sm");
    const retryBtn = mkBtn(
      "Retry",
      "btn btn-secondary btn-sm",
      () => void hydrateEvidenceGallery(host, repo, runIds, csrf),
    );
    errWrap.append(
      mk(
        "p",
        "ac-term-error",
        `Could not load run artifacts: ${failed[0]?.error || "request failed"}`,
      ),
      retryBtn,
    );
    host.replaceChildren(errWrap);
    return;
  }
  if (found.length === 0) {
    host.replaceChildren(
      mk("p", "muted", "No unexpired video, screenshot, or report artifacts found."),
    );
    return;
  }
  const grid = mk("div", "evidence-media-grid");
  for (const { runId, art } of found.slice(0, 8))
    grid.appendChild(buildMediaArtifactCard(repo, runId, art, csrf));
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
