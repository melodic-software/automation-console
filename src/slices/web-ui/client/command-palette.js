import { byId, closeOverlay, isOverlayOpen, openOverlay } from "./overlays.js";

let paletteHooks = {};
let activeIndex = 0;
let visibleItems = [];
let globalPrIndex = [];
let prIndexLoaded = false;
let searchDebounce = null;

async function ensureGlobalPrIndex() {
  if (prIndexLoaded) return;
  try {
    const res = await fetch("/api/session", { credentials: "same-origin" });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const prs = data?.commandIndex?.prs;
    if (Array.isArray(prs)) {
      globalPrIndex = prs.filter(
        (p) =>
          p && typeof p.label === "string" && typeof p.href === "string" && p.href.startsWith("/"),
      );
      prIndexLoaded = true;
    }
  } catch {
    void 0;
  }
}

function collectRepoScopeItems() {
  const scopeSelect = document.querySelector("[data-scope-select]");
  if (!(scopeSelect instanceof HTMLSelectElement)) return [];
  return [...scopeSelect.options].map((opt) => {
    const repo = opt.value;
    return {
      group: "Repositories",
      label: repo ? `Scope: ${repo}` : "Scope: All repositories",
      run: () => {
        const next = new URL(window.location.href);
        if (repo) next.searchParams.set("repo", repo);
        else next.searchParams.delete("repo");
        next.searchParams.delete("page");
        next.searchParams.delete("open");
        paletteHooks.navigateTo?.(next.href);
      },
    };
  });
}

function collectPullRequestItems() {
  const seen = new Set();
  const out = [];
  for (const pr of globalPrIndex) {
    if (seen.has(pr.href)) continue;
    seen.add(pr.href);
    const label = pr.sub ? `${pr.label} (${pr.sub})` : pr.label;
    out.push({
      group: "Pull requests",
      label,
      run: () => paletteHooks.navigateTo?.(pr.href),
    });
  }
  for (const pr of document.querySelectorAll("[data-pr-item]")) {
    const label = pr.getAttribute("data-pr-label") ?? "";
    const href = pr.getAttribute("data-pr-href") ?? "";
    if (!label || !href || seen.has(href)) continue;
    seen.add(href);
    out.push({ group: "Pull requests", label, run: () => paletteHooks.navigateTo?.(href) });
  }
  return out;
}

const SYSTEM_VIEW_INDEX = Object.freeze([
  ["Incidents", "Active incidents", "incidents", "blast radius broken main blockers"],
  ["Incidents", "Pull requests", "pulls", "prs open queue checks"],
  ["Incidents", "Alerts", "alerts", "bottlenecks warnings"],
  ["Incidents", "Slow checks", "slow", "ci duration p90"],
  ["Incidents", "Main branch", "main", "default branch red passing"],
  ["Fleet & Levers", "Fleet matrix & levers", "matrix", "repos repositories concurrency"],
  ["Fleet & Levers", "Configuration", "configuration", "config automation.json settings"],
  ["Spend & Waste", "By workflow", "workflows", "cost budget usd spend"],
  ["Spend & Waste", "Turn limits", "limits", "max turns waste"],
  ["Spend & Waste", "By model", "models", "claude opus gemini codex cost"],
  ["Spend & Waste", "By credential", "credentials", "oauth metered budget"],
  ["Delivery & Traces", "Exit targets", "targets", "dod scorecard delivery"],
  ["Delivery & Traces", "Stage activity", "activity", "pipeline throughput stages"],
  ["Delivery & Traces", "KPI scorecard", "metrics", "lead time velocity kpi"],
  ["Delivery & Traces", "DevEx & outer loop", "devex", "developer experience hooks"],
  ["Delivery & Traces", "Correlated traces", "traces", "otel logs spans trace"],
  ["Worktrees & Diagnostics", "Local worktrees", "worktrees", "git branches dirty"],
  ["Worktrees & Diagnostics", "Collection health", "collection", "etag systemd ccar diagnostics"],
  ["Worktrees & Diagnostics", "Data sources", "sources", "provenance feeds snapshot"],
]);

function collectSystemViewItems() {
  const scopeRepo =
    new URLSearchParams(window.location.search).get("repo") ||
    (document.body.dataset.scopeRepo ?? "");
  return SYSTEM_VIEW_INDEX.map(([section, label, tab, aliases]) => {
    const params = new URLSearchParams({ view: "system", tab });
    if (scopeRepo) params.set("repo", scopeRepo);
    const href = `/?${params.toString()}`;
    return {
      group: `System · ${section}`,
      label,
      aliases,
      run: () => paletteHooks.navigateTo?.(href),
    };
  });
}

function appendHighlightedText(container, text, query) {
  if (!query) {
    container.textContent = text;
    return;
  }
  const lower = text.toLowerCase();
  const idx = lower.indexOf(query);
  if (idx < 0) {
    container.textContent = text;
    return;
  }
  if (idx > 0) container.appendChild(document.createTextNode(text.slice(0, idx)));
  const mark = document.createElement("mark");
  mark.className = "cmd-mark";
  mark.textContent = text.slice(idx, idx + query.length);
  container.appendChild(mark);
  if (idx + query.length < text.length) {
    container.appendChild(document.createTextNode(text.slice(idx + query.length)));
  }
}

function collectItems() {
  const items = [];
  for (const link of document.querySelectorAll("#topics a[href]")) {
    const label =
      (link instanceof HTMLElement ? link.dataset.hubLabel : "") ||
      link.querySelector(".rail-link-label")?.textContent?.trim() ||
      link.textContent?.trim();
    const href = link.getAttribute("href");
    if (label && href) {
      items.push({ group: "Hubs", label, aliases: "", run: () => paletteHooks.navigateTo?.(href) });
    }
  }
  items.push(...collectSystemViewItems(), ...collectRepoScopeItems(), ...collectPullRequestItems());
  items.push(
    {
      group: "Actions",
      label: "Toggle dark / light theme",
      run: () => {
        const cur = document.documentElement.dataset.theme;
        paletteHooks.updatePref?.("theme", cur === "light" ? "dark" : "light");
      },
    },
    {
      group: "Actions",
      label: "Toggle semantic / monochrome signals",
      run: () => {
        const cur = document.documentElement.dataset.signals;
        paletteHooks.updatePref?.("signals", cur === "monochrome" ? "semantic" : "monochrome");
      },
    },
    {
      group: "Actions",
      label: "Open standalone static report (/report)",
      run: () => window.location.assign("/report"),
    },
  );
  return items;
}

function syncActiveOption() {
  const list = byId("cmdk-results");
  const input = byId("cmdk-input");
  if (!list) return;
  const options = [...list.querySelectorAll('[role="option"]')];
  let activeId = "";
  for (let i = 0; i < options.length; i += 1) {
    const opt = options[i];
    const selected = i === activeIndex;
    opt.classList.toggle("is-active", selected);
    opt.classList.toggle("selected", selected);
    opt.setAttribute("aria-selected", String(selected));
    if (selected) {
      activeId = opt.id;
      opt.scrollIntoView({ block: "nearest" });
    }
  }
  if (input instanceof HTMLInputElement) {
    if (activeId) input.setAttribute("aria-activedescendant", activeId);
    else input.removeAttribute("aria-activedescendant");
  }
}

function renderList(query) {
  const list = byId("cmdk-results");
  if (!list) return;
  const q = query.trim().toLowerCase();
  const all = collectItems();
  visibleItems = q
    ? all.filter((item) =>
        `${item.group} ${item.label} ${item.aliases ?? ""}`.toLowerCase().includes(q),
      )
    : all.slice(0, 28);
  activeIndex = Math.min(activeIndex, Math.max(0, visibleItems.length - 1));
  list.replaceChildren();

  if (visibleItems.length === 0) {
    const box = document.createElement("div");
    box.className = "cmd-empty-box";
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = `No matches for "${query.trim()}".`;
    const actions = document.createElement("div");
    actions.className = "flex-row";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "btn btn-secondary btn-sm";
    clearBtn.textContent = "Clear search";
    clearBtn.addEventListener("click", () => {
      const inp = byId("cmdk-input");
      if (inp instanceof HTMLInputElement) {
        inp.value = "";
        inp.focus();
      }
      renderList("");
    });
    const sysBtn = document.createElement("button");
    sysBtn.type = "button";
    sysBtn.className = "btn btn-ghost btn-sm";
    sysBtn.textContent = "Browse System";
    sysBtn.addEventListener("click", () => {
      closePalette();
      paletteHooks.navigateTo?.("/?view=system");
    });
    const runBtn = document.createElement("button");
    runBtn.type = "button";
    runBtn.className = "btn btn-ghost btn-sm";
    runBtn.textContent = "+ Run task";
    runBtn.addEventListener("click", () => {
      closePalette();
      document.getElementById("topbar-run-task-btn")?.click();
    });
    actions.append(clearBtn, sysBtn, runBtn);
    box.append(empty, actions);
    list.appendChild(box);
    syncActiveOption();
    return;
  }

  const frag = document.createDocumentFragment();
  for (let i = 0; i < visibleItems.length; i += 1) {
    const item = visibleItems[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `cmdk-opt-${i}`;
    btn.tabIndex = -1;
    btn.className =
      i === activeIndex ? "cmd-row cmdk-item is-active selected" : "cmd-row cmdk-item";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(i === activeIndex));

    const lbl = document.createElement("span");
    lbl.className = "cmd-row-title";
    appendHighlightedText(lbl, item.label, q);

    const grp = document.createElement("span");
    grp.className = "cmd-category";
    grp.textContent = item.group;

    btn.append(lbl, grp);
    btn.addEventListener("click", () => {
      closePalette();
      item.run();
    });
    frag.appendChild(btn);
  }
  list.appendChild(frag);
  syncActiveOption();
}

function moveSelection(delta) {
  if (visibleItems.length === 0) return;
  activeIndex = (activeIndex + delta + visibleItems.length) % visibleItems.length;
  syncActiveOption();
}

function closePalette() {
  const input = byId("cmdk-input");
  if (input) input.setAttribute("aria-expanded", "false");
  closeOverlay("cmdk");
}

function openCommandPalette(trigger = null) {
  const dialog = byId("cmdk-dialog");
  const input = byId("cmdk-input");
  if (!(dialog instanceof HTMLDialogElement)) return;
  openOverlay({
    id: "cmdk",
    el: dialog,
    modal: true,
    trigger,
    initialFocus: input instanceof HTMLInputElement ? input : null,
    onClose: () => input?.setAttribute("aria-expanded", "false"),
  });
  activeIndex = 0;
  if (input instanceof HTMLInputElement) {
    input.value = "";
    input.setAttribute("aria-expanded", "true");
  }
  renderList("");
  void ensureGlobalPrIndex().then(() => {
    if (isOverlayOpen("cmdk")) {
      renderList(input instanceof HTMLInputElement ? input.value : "");
    }
  });
}

function flushPendingSearch(input) {
  if (searchDebounce === null) return;
  window.clearTimeout(searchDebounce);
  searchDebounce = null;
  activeIndex = 0;
  renderList(input.value);
}

function handlePaletteKeydown(ev, input) {
  if (ev.isComposing || ev.keyCode === 229) return;
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    return moveSelection(1);
  }
  if (ev.key === "ArrowUp") {
    ev.preventDefault();
    return moveSelection(-1);
  }
  if (ev.key === "Home" && visibleItems.length > 0) {
    ev.preventDefault();
    activeIndex = 0;
    return syncActiveOption();
  }
  if (ev.key === "End" && visibleItems.length > 0) {
    ev.preventDefault();
    activeIndex = visibleItems.length - 1;
    return syncActiveOption();
  }
  if (ev.key !== "Enter") return;
  flushPendingSearch(input);
  const chosen = visibleItems[activeIndex];
  if (!chosen) return;
  ev.preventDefault();
  closePalette();
  chosen.run();
}

export function initCommandPalette(hooks = {}) {
  paletteHooks = hooks;
  const input = byId("cmdk-input");
  if (input instanceof HTMLInputElement) {
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", "cmdk-results");
    input.setAttribute("aria-expanded", "false");
    input.addEventListener("input", () => {
      if (searchDebounce !== null) window.clearTimeout(searchDebounce);
      searchDebounce = window.setTimeout(() => {
        searchDebounce = null;
        activeIndex = 0;
        renderList(input.value);
      }, 80);
    });
    input.addEventListener("keydown", (ev) => handlePaletteKeydown(ev, input));
  }

  byId("cmdk-trigger")?.addEventListener("click", (ev) => openCommandPalette(ev.currentTarget));
  byId("cmdk-close")?.addEventListener("click", closePalette);
  window.addEventListener("ac:snapshot-updated", () => {
    prIndexLoaded = false;
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.isComposing || ev.keyCode === 229) return;
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      if (isOverlayOpen("cmdk")) closePalette();
      else openCommandPalette(document.activeElement);
    }
  });
}
