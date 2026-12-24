import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { getIconInnerSvg } from "./icons.ts";
import type { HubDefinition, HubId } from "./registry-types.ts";
import { HUB_LABELS } from "./ui-primitives.ts";
import { renderNeedsYouView } from "./view-needs-you.ts";
import { renderRunsView } from "./view-runs.ts";
import { renderSessionsView } from "./view-sessions.ts";
import { renderSystemView } from "./view-system.ts";

function defineHub(def: HubDefinition<Model>): HubDefinition<Model> {
  return Object.freeze(def);
}

export const HUB_MANIFEST: readonly HubDefinition<Model>[] = Object.freeze([
  defineHub({
    id: "needs-you",
    label: HUB_LABELS["needs-you"],
    group: "primary",
    chordKey: "i",
    iconSvgPath: getIconInnerSvg("needs-you"),
    render: (vm, q) => renderNeedsYouView(vm, q),
  }),
  defineHub({
    id: "sessions",
    label: HUB_LABELS.sessions,
    group: "primary",
    chordKey: "s",
    iconSvgPath: getIconInnerSvg("sessions"),
    render: (vm, q, extras) => renderSessionsView(vm, q, extras),
  }),
  defineHub({
    id: "runs",
    label: HUB_LABELS.runs,
    group: "primary",
    chordKey: "r",
    iconSvgPath: getIconInnerSvg("runs"),
    render: (vm, q, extras) => renderRunsView(vm, q, extras),
  }),
  defineHub({
    id: "system",
    label: HUB_LABELS.system,
    group: "system",
    chordKey: "y",
    iconSvgPath: getIconInnerSvg("system"),
    render: (vm, q, extras) => renderSystemView(vm, q, extras),
  }),
]);

export function findHubDefinition(hubId: HubId): HubDefinition<Model> {
  return HUB_MANIFEST.find((h) => h.id === hubId) ?? (HUB_MANIFEST[0] as HubDefinition<Model>);
}
