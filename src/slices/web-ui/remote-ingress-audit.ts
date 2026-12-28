import type { AuditLogger } from "./audit-log.ts";
import type { CfAccessIdentity } from "./cf-access-jwt.ts";

export type RemoteIngressAuditAction =
  "hil.async-resume" | "hil.release-hold" | "remote-ingress.read";

export interface IngressAuditor {
  readonly record: (
    action: RemoteIngressAuditAction,
    path: string,
    identity: CfAccessIdentity,
  ) => void;
  readonly flush: () => void;
}

export function createIngressAuditor(auditLog: AuditLogger, windowMs: number): IngressAuditor {
  const denied = new Map<
    RemoteIngressAuditAction,
    { path: string; suppressed: number; timer: ReturnType<typeof setTimeout> }
  >();
  const write = (
    action: RemoteIngressAuditAction,
    outcome: "allowed" | "denied",
    accessEmail: string,
    path: string,
    suppressed = 0,
  ) => {
    try {
      auditLog.record({
        action,
        outcome,
        details: {
          remoteIngress: true,
          accessEmail,
          path,
          ...(suppressed > 0 ? { suppressed } : {}),
        },
      });
    } catch {
      return;
    }
  };
  const flushAction = (action: RemoteIngressAuditAction) => {
    const state = denied.get(action);
    if (!state) return;
    clearTimeout(state.timer);
    denied.delete(action);
    if (state.suppressed > 0) write(action, "denied", "unknown", state.path, state.suppressed);
  };
  return {
    record: (action, path, identity) => {
      if (identity.valid) return write(action, "allowed", identity.email ?? "unknown", path);
      const state = denied.get(action);
      if (state) {
        state.suppressed += 1;
        return;
      }
      write(action, "denied", "unknown", path);
      const timer = setTimeout(() => flushAction(action), windowMs);
      timer.unref();
      denied.set(action, { path, suppressed: 0, timer });
    },
    flush: () => {
      for (const action of [...denied.keys()]) flushAction(action);
    },
  };
}
