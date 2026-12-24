import { capturePaneText, type TmuxExecImpl } from "./tmux-runner.ts";

const LINE_BREAK_BEFORE_PANE_RECORD = /\n(?=[^\t\n]+\t[01]\t[^\t\n]*\t[^\t\n]*\t%\d+\t)/u;
const MAKE_TMUX_REAP_LOST_CHILDREN = ["run-shell", "true"] as const;

/** Live pane metadata queried from `tmux list-panes`. */
export interface LiveTmuxPaneInfo {
  readonly tmuxName: string;
  readonly paneId: string;
  readonly paneDead: boolean;
  readonly exitCode: number | null;
  readonly currentPath: string | null;
  readonly panePid: number | null;
  readonly attachedClients: number;
}

function parseDeadExitCode(
  deadStatus: string | undefined,
  deadSignal: string | undefined,
): number | null {
  if (deadStatus && Number.isFinite(Number(deadStatus))) return Number(deadStatus);
  if (deadSignal && Number.isFinite(Number(deadSignal))) return 128 + Number(deadSignal);
  return null;
}

function readExitCodeAfterForcedReap(
  runTmux: TmuxExecImpl,
  socketName: string,
  paneId: string,
): number | null {
  const out = runTmux(
    socketName,
    [
      ...MAKE_TMUX_REAP_LOST_CHILDREN,
      ";",
      "display-message",
      "-p",
      "-t",
      paneId,
      "#{pane_dead_status}\t#{pane_dead_signal}",
    ],
    { allowFail: true },
  );
  const [deadStatus, deadSignal] = (out ?? "").split("\n", 1)[0]?.split("\t") ?? [];
  return parseDeadExitCode(deadStatus, deadSignal);
}

function readPrintedExitCode(
  runTmux: TmuxExecImpl,
  socketName: string,
  paneId: string,
): number | null {
  const snap = capturePaneText(runTmux, socketName, paneId, 10);
  const match = snap ? /Pane is dead \(status (\d+)/u.exec(snap) : null;
  return match?.[1] ? Number(match[1]) : null;
}

function resolveDeadExitCode(
  runTmux: TmuxExecImpl,
  socketName: string,
  pane: {
    readonly paneId: string;
    readonly deadStatus: string | undefined;
    readonly deadSignal: string | undefined;
  },
): number | null {
  const reported = parseDeadExitCode(pane.deadStatus, pane.deadSignal);
  if (reported !== null) return reported;
  return (
    readExitCodeAfterForcedReap(runTmux, socketName, pane.paneId) ??
    readPrintedExitCode(runTmux, socketName, pane.paneId)
  );
}

/** Query live tmux panes across the isolated socket. */
export function queryLiveTmuxPanes(
  runTmux: TmuxExecImpl,
  socketName: string,
): Map<string, LiveTmuxPaneInfo> {
  const format = [
    "#{session_name}",
    "#{pane_dead}",
    "#{pane_dead_status}",
    "#{pane_dead_signal}",
    "#{pane_id}",
    "#{pane_pid}",
    "#{session_attached}",
    "#{pane_current_path}",
  ].join("\t");
  const out = runTmux(socketName, ["list-panes", "-a", "-F", format], { allowFail: true });
  const byName = new Map<string, LiveTmuxPaneInfo>();
  if (!out) return byName;
  for (const record of out.replace(/\n$/u, "").split(LINE_BREAK_BEFORE_PANE_RECORD)) {
    const [name, dead, deadStatus, deadSignal, paneId, pid, attached, ...pathParts] =
      record.split("\t");
    if (!name || !paneId || byName.has(name)) continue;
    const paneDead = dead === "1";
    byName.set(name, {
      tmuxName: name,
      paneId,
      paneDead,
      exitCode: paneDead
        ? resolveDeadExitCode(runTmux, socketName, { paneId, deadStatus, deadSignal })
        : null,
      currentPath: pathParts.join("\t") || null,
      panePid: pid ? Number(pid) : null,
      attachedClients: Number(attached) || 0,
    });
  }
  return byName;
}
