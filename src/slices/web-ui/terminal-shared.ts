export { createCapacityPolicy } from "../../shared/capacity-policy.ts";
export { resolveConsoleSwitches } from "../../shared/config-switches.ts";
export { GIT_SHA_RE } from "../../shared/contracts/telemetry-record-helpers.ts";
export {
  describeBrokenGhOutput,
  errorMessage,
  isPlainObject,
  parseJsonFileText,
  tryParseJson,
} from "../../shared/guards.ts";
export {
  formatHilRepoAllowlistHint,
  HIL_REPO_NOT_ALLOWLISTED_MESSAGE,
} from "../../shared/hil-hints.ts";
export { HOLD_LABEL } from "../../shared/needs-you-signals.ts";
export {
  type CapacityGuardPort,
  type CleanupTerminalSessionsInput,
  type CleanupTerminalSessionsResult,
  errPortResult,
  type ListTerminalSessionsFilter,
  type LocalCapacitySnapshot,
  okPortResult,
  type PlacementRepoVisibility,
  type PortResult,
  type SessionCategory,
  type SessionEnvironment,
  type SessionState,
  type SpawnTerminalSessionInput,
  type TerminalSessionPort,
  type TerminalSessionSummary,
  type UpdateTerminalSessionInput,
} from "../../shared/ports/index.ts";
export type { RepoConventionSummary } from "../../shared/types.ts";
export {
  type HandoffCheckpoint,
  normalizeWorkStatus,
  parseHandoffCheckpoint,
} from "../../shared/work-lifecycle.ts";
