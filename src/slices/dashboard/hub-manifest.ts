import type { DashboardViewModel as Model } from "./dashboard-model.ts";
import { getIconInnerSvg } from "./icons.ts";
import type { HubDefinition, HubId } from "./registry-types.ts";
import { HUB_LABELS } from "./ui-primitives.ts";
import { renderHealthWasteView } from "./view-health-waste.ts";
import { renderIncidentsView } from "./view-incidents.ts";
import { renderNeedsYouView } from "./view-needs-you.ts";
import { renderSessionsView } from "./view-sessions.ts";

function defineHub(def: HubDefinition<Model>): HubDefinition<Model> {
  return Object.freeze(def);
}

/** Single-SSOT manifest of the 4 operator use-case views in the Left Navigation Rail. */
export const HUB_MANIFEST: readonly HubDefinition<Model>[] = Object.freeze([
  defineHub({
    id: "needs-you",
    label: HUB_LABELS["needs-you"],
    group: "primary",
    chordKey: "n",
    iconSvgPath: getIconInnerSvg("needs-you"),
    render: (vm, q) => renderNeedsYouView(vm, q),
  }),
  defineHub({
    id: "incidents",
    label: HUB_LABELS.incidents,
    group: "primary",
    chordKey: "i",
    iconSvgPath: getIconInnerSvg("incidents"),
    render: (vm, q, extras) => renderIncidentsView(vm, q, extras),
  }),
  defineHub({
    id: "health-waste",
    label: HUB_LABELS["health-waste"],
    group: "primary",
    chordKey: "h",
    iconSvgPath: getIconInnerSvg("health-waste"),
    render: (vm, q, extras) => renderHealthWasteView(vm, q, Boolean(extras.hilEnabled)),
  }),
  defineHub({
    id: "sessions",
    label: HUB_LABELS.sessions,
    group: "primary",
    chordKey: "s",
    iconSvgPath: getIconInnerSvg("sessions"),
    render: (vm, q, extras) => renderSessionsView(vm, q, extras),
  }),
]);

/** Look up a hub definition by canonical HubId, defaulting to Needs You. */
export function findHubDefinition(hubId: HubId): HubDefinition<Model> {
  return HUB_MANIFEST.find((h) => h.id === hubId) ?? (HUB_MANIFEST[0] as HubDefinition<Model>);
}
