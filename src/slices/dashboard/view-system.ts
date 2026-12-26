import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { countActiveIncidents } from "./incidents-model.ts";
import type { Query } from "./query.ts";
import type { RenderExtras } from "./registry-types.ts";
import { renderSubTabs } from "./ui-primitives.ts";
import { renderHealthWasteView } from "./view-health-waste.ts";
import { renderIncidentsView } from "./view-incidents.ts";

const INCIDENT_TABS = new Set(["incidents", "active", "pulls", "alerts", "slow", "main"]);
const SPEND_TABS = new Set(["workflows", "limits", "models", "credentials"]);
const DELIVERY_TABS = new Set(["targets", "activity", "metrics", "devex", "traces"]);
const WORKTREES_TABS = new Set(["worktrees", "collection", "sources"]);

function resolveSystemTopTab(rawTab: string): string {
  if (!rawTab || INCIDENT_TABS.has(rawTab)) return "incidents";
  if (SPEND_TABS.has(rawTab)) return "workflows";
  if (DELIVERY_TABS.has(rawTab)) return "targets";
  if (WORKTREES_TABS.has(rawTab)) return "worktrees";
  return "matrix";
}

export function renderSystemView(vm: Model, q: Query, extras: RenderExtras = {}): string {
  const rawTab = q.tab || "incidents";
  const topTab = resolveSystemTopTab(rawTab);
  const activeIncidentCount = countActiveIncidents(vm, q.repo);
  const systemTabs = renderSubTabs("system", topTab, q, {
    incidents: activeIncidentCount,
  });

  const bodyHtml = INCIDENT_TABS.has(rawTab)
    ? renderIncidentsView(vm, { ...q, tab: rawTab }, extras)
    : renderHealthWasteView(vm, { ...q, tab: rawTab }, Boolean(extras.hilEnabled));

  return `<div class="system-hub stack-md">
    <div class="between section-head system-hub-bar">
      <div>
        <h1>System</h1>
        <p class="muted">Incidents, fleet matrix, spend &amp; waste, delivery &amp; traces, worktrees, and collection diagnostics</p>
      </div>
      ${systemTabs}
    </div>
    ${bodyHtml}
  </div>`;
}
