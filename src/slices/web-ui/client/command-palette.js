let paletteHooks = {};
let activeIndex = 0;
let visibleItems = [];

function byId(id) {
  return document.getElementById(id);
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

function collectItems() {
  const items = [];
  for (const link of document.querySelectorAll("#topics a[href]")) {
    const label = link.textContent?.trim();
    const href = link.getAttribute("href");
    if (label && href)
      items.push({ group: "Hubs", label, run: () => paletteHooks.navigateTo?.(href) });
  }
  items.push(...collectRepoScopeItems());
  for (const pr of document.querySelectorAll("[data-pr-item]")) {
    const label = pr.getAttribute("data-pr-label") ?? "";
    const href = pr.getAttribute("data-pr-href") ?? "";
    if (label && href)
      items.push({ group: "Pull requests", label, run: () => paletteHooks.navigateTo?.(href) });
  }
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
      run: () => {
        window.location.assign("/report");
      },
    },
  );
  return items;
}

function closePalette() {
  const dialog = byId("cmdk-dialog");
  if (dialog instanceof HTMLDialogElement && dialog.open) {
    dialog.close();
  }
}

function renderList(query) {
  const list = byId("cmdk-results");
  if (!list) return;
  const q = query.trim().toLowerCase();
  const all = collectItems();
  visibleItems = q
    ? all.filter((item) => `${item.group} ${item.label}`.toLowerCase().includes(q))
    : all.slice(0, 18);
  activeIndex = Math.min(activeIndex, Math.max(0, visibleItems.length - 1));
  list.replaceChildren();

  if (visibleItems.length === 0) {
    const empty = document.createElement("p");
    empty.className = "note";
    empty.textContent = "No matching commands or destinations.";
    list.appendChild(empty);
    return;
  }

  for (let i = 0; i < visibleItems.length; i += 1) {
    const item = visibleItems[i];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = i === activeIndex ? "cmdk-item is-active" : "cmdk-item";
    btn.setAttribute("role", "option");
    btn.setAttribute("aria-selected", String(i === activeIndex));
    const grp = document.createElement("span");
    grp.className = "cmdk-group";
    grp.textContent = item.group;
    const lbl = document.createElement("span");
    lbl.textContent = item.label;
    btn.append(grp, lbl);
    btn.addEventListener("click", () => {
      closePalette();
      item.run();
    });
    list.appendChild(btn);
  }
}

function updateSelection(delta) {
  if (visibleItems.length === 0) return;
  activeIndex = (activeIndex + delta + visibleItems.length) % visibleItems.length;
  const input = byId("cmdk-input");
  renderList(input instanceof HTMLInputElement ? input.value : "");
}

export function openCommandPalette() {
  const dialog = byId("cmdk-dialog");
  const input = byId("cmdk-input");
  if (!(dialog instanceof HTMLDialogElement)) return;
  if (!dialog.open) dialog.showModal();
  activeIndex = 0;
  if (input instanceof HTMLInputElement) {
    input.value = "";
    renderList("");
    input.focus();
  }
}

export function initCommandPalette(hooks = {}) {
  paletteHooks = hooks;
  const dialog = byId("cmdk-dialog");
  const input = byId("cmdk-input");
  byId("cmdk-trigger")?.addEventListener("click", openCommandPalette);
  byId("cmdk-close")?.addEventListener("click", closePalette);

  if (dialog instanceof HTMLDialogElement) {
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) closePalette();
    });
    dialog.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closePalette();
      }
    });
  }

  if (input instanceof HTMLInputElement) {
    input.addEventListener("input", () => {
      activeIndex = 0;
      renderList(input.value);
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        closePalette();
      } else if (ev.key === "ArrowDown") {
        ev.preventDefault();
        updateSelection(1);
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        updateSelection(-1);
      } else if (ev.key === "Enter" && visibleItems[activeIndex]) {
        ev.preventDefault();
        const chosen = visibleItems[activeIndex];
        closePalette();
        chosen.run();
      }
    });
  }

  document.addEventListener("keydown", (ev) => {
    if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
      ev.preventDefault();
      if (dialog instanceof HTMLDialogElement && dialog.open) closePalette();
      else openCommandPalette();
    }
  });
}
