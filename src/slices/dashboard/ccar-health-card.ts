import type { CcarHealthSnapshot } from "../../shared/ccar-types.ts";
import type { MetricTone } from "./formatters.ts";
import { escapeHtml as esc } from "./section-renderers.ts";
import { renderBadge } from "./ui-primitives.ts";

function resolveCcarBadge(ccar: CcarHealthSnapshot): {
  readonly label: string;
  readonly tone: MetricTone;
} {
  if (!ccar.available) return { label: "Unavailable", tone: "warn" };
  if (ccar.refreshErrors.length > 0 || ccar.alerts.length > 0) {
    return {
      label: `${ccar.alerts.length} alerts · ${ccar.refreshErrors.length} errors`,
      tone: "danger",
    };
  }
  if (ccar.stale.length > 0) {
    return { label: `${ccar.stale.length} stale`, tone: "warn" };
  }
  return { label: "Healthy", tone: "ok" };
}

export function renderCcarHealthCard(ccar: CcarHealthSnapshot | null | undefined): string {
  if (!ccar) return "";
  const statusBadge = resolveCcarBadge(ccar);
  if (!ccar.available) {
    return `<section class="card stack-sm" data-diagnostics-card="ccar-health" aria-labelledby="diag-ccar-heading">
      <div class="card-head">
        <h2 id="diag-ccar-heading">Account rotation (ccar)</h2>
        ${renderBadge(statusBadge.label, statusBadge.tone)}
      </div>
      <p class="muted">${esc(ccar.error ?? "Loopback health endpoint unreachable.")}</p>
      <div class="muted">Read-only loopback check: <code>${esc(ccar.endpointUrl)}</code></div>
    </section>`;
  }

  const onlinePeers = ccar.peers.filter((peer) => peer.online).length;
  const onlineLanes = ccar.activeLanes.filter((lane) => lane.online).length;
  const machineLabel = ccar.machineLabel || ccar.machineId || "local";
  const versionTag = ccar.version ? ` v${ccar.version}` : "";
  const cacheTag = ccar.fromCache ? " · ETag 304 cached" : "";
  const nextPick = ccar.nextCiPick ? `Next CI pick: ${ccar.nextCiPick}` : "Next CI pick: none";
  const refreshLabel = ccar.refreshInProgress ? "Refresh in progress" : "Refresh idle";

  return `<section class="card stack-sm" data-diagnostics-card="ccar-health" aria-labelledby="diag-ccar-heading">
    <div class="card-head">
      <h2 id="diag-ccar-heading">Account rotation (ccar)</h2>
      ${renderBadge(statusBadge.label, statusBadge.tone)}
    </div>
    <div class="check-value">${esc(machineLabel)}${esc(versionTag)} · ${onlineLanes}/${ccar.activeLanes.length} lanes online</div>
    <div class="muted">Peers: ${onlinePeers}/${ccar.peers.length} online · Burn-now: ${ccar.burnNow.length} · Stale: ${ccar.stale.length} · ${esc(refreshLabel)}${esc(cacheTag)}</div>
    <div class="muted">${esc(nextPick)} · Diagnostics recorded: ${ccar.diagnosticsErrorCount}</div>
  </section>`;
}
