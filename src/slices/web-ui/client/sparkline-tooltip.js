let tooltipEl = null;
let activeSvg = null;
let activeIndex = -1;
let lastPointerX = null;
let initialized = false;

function ensureTooltip() {
  if (tooltipEl?.isConnected) return tooltipEl;
  tooltipEl = document.createElement("div");
  tooltipEl.className = "spark-tooltip";
  tooltipEl.setAttribute("role", "status");
  tooltipEl.hidden = true;
  document.body.appendChild(tooltipEl);
  return tooltipEl;
}

export function parseSparklinePoints(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length < 2) return null;
    if (!parsed.every((v) => typeof v === "number" && Number.isFinite(v))) return null;
    return parsed;
  } catch {
    return null;
  }
}

function parsePoints(svg) {
  return parseSparklinePoints(svg.getAttribute("data-points"));
}

function formatPointValue(value, ariaLabel) {
  const lower = String(ariaLabel ?? "").toLowerCase();
  if (lower.includes("lead") || lower.includes("duration") || lower.includes("time")) {
    if (value < 1000) return `${Math.round(value)}ms`;
    const s = value / 1000;
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = s / 60;
    if (m < 60) return `${m.toFixed(1)}m`;
    return `${(m / 60).toFixed(1)}h`;
  }
  if (
    value >= 0 &&
    value <= 1 &&
    (lower.includes("rate") || lower.includes("share") || lower.includes("limit"))
  ) {
    return `${Math.round(value * 100)}%`;
  }
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function hideTooltip() {
  if (tooltipEl) tooltipEl.hidden = true;
  activeSvg = null;
  activeIndex = -1;
  lastPointerX = null;
}

function showPointTooltip(svg, points, idx) {
  const tip = ensureTooltip();
  const rect = svg.getBoundingClientRect();
  const ratio = points.length > 1 ? idx / (points.length - 1) : 0;
  const x = rect.left + window.scrollX + ratio * rect.width;
  const y = rect.top + window.scrollY - 28;
  const formatted = formatPointValue(points[idx], svg.getAttribute("aria-label"));
  tip.textContent = `#${idx + 1}/${points.length}: ${formatted}`;
  tip.style.left = `${Math.round(x)}px`;
  tip.style.top = `${Math.max(4, Math.round(y))}px`;
  tip.hidden = false;
  activeSvg = svg;
  activeIndex = idx;
}

function handlePointerSample(svg, clientX) {
  const points = parsePoints(svg);
  if (!points) return;
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0) return;
  const rel = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const rawIdx = rel * (points.length - 1);
  if (activeSvg === svg && activeIndex >= 0 && lastPointerX !== null) {
    const stepPx = rect.width / Math.max(1, points.length - 1);
    if (Math.abs(clientX - lastPointerX) < Math.min(4, stepPx * 0.25)) return;
  }
  lastPointerX = clientX;
  const nextIdx = Math.round(rawIdx);
  if (activeSvg === svg && nextIdx === activeIndex) return;
  showPointTooltip(svg, points, nextIdx);
}

export function hydrateSparklines(root = document) {
  for (const svg of root.querySelectorAll("svg.sparkline[data-points]")) {
    if (!svg.hasAttribute("tabindex")) svg.setAttribute("tabindex", "0");
  }
}

function handleSparkKeydown(ev) {
  const active = document.activeElement;
  const svg = active instanceof Element ? active.closest("svg.sparkline[data-points]") : null;
  if (!svg) return;
  if (ev.key === "Escape") {
    hideTooltip();
    return;
  }
  if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
  const points = parsePoints(svg);
  if (!points) return;
  ev.preventDefault();
  const isRight = ev.key === "ArrowRight";
  const next =
    activeSvg === svg
      ? Math.max(0, Math.min(points.length - 1, activeIndex + (isRight ? 1 : -1)))
      : isRight
        ? 0
        : points.length - 1;
  showPointTooltip(svg, points, next);
}

export function initSparklineTooltips() {
  hydrateSparklines(document);
  if (initialized) return;
  initialized = true;

  document.addEventListener("pointermove", (ev) => {
    const svg =
      ev.target instanceof Element ? ev.target.closest("svg.sparkline[data-points]") : null;
    if (!svg) {
      if (activeSvg) hideTooltip();
      return;
    }
    handlePointerSample(svg, ev.clientX);
  });

  document.addEventListener("pointerdown", (ev) => {
    const svg =
      ev.target instanceof Element ? ev.target.closest("svg.sparkline[data-points]") : null;
    if (svg) handlePointerSample(svg, ev.clientX);
    else if (activeSvg) hideTooltip();
  });

  document.addEventListener("keydown", handleSparkKeydown);

  document.addEventListener("focusout", (ev) => {
    if (ev.target === activeSvg) hideTooltip();
  });
  window.addEventListener("scroll", hideTooltip, { passive: true });
  window.addEventListener("ac:fragment-swapped", () => {
    hideTooltip();
    hydrateSparklines(document);
  });
}
