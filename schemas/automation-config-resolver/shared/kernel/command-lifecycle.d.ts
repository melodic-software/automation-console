import type { StopReason } from "./domain-values.ts";
import type { Result } from "./types.ts";
export declare const COMMAND_LIFECYCLE_STATES: readonly ["queued", "preparing", "running", "validating", "completed", "failed", "handed-off", "cancelled"];
export type CommandLifecycleState = (typeof COMMAND_LIFECYCLE_STATES)[number];
export declare const COMMAND_LIFECYCLE_TERMINAL_STATES: readonly ["completed", "failed", "handed-off", "cancelled"];
export type CommandLifecycleTerminalState = (typeof COMMAND_LIFECYCLE_TERMINAL_STATES)[number];
export declare const COMMAND_LIFECYCLE_EVENTS: readonly ["prepare", "start", "validate", "complete", "fail", "handoff", "cancel"];
export type CommandLifecycleEvent = (typeof COMMAND_LIFECYCLE_EVENTS)[number];
export type HandoffReason = "credit-stop" | "limit-stop" | "auth";
export interface CommandLifecycleTransitionEntry {
    readonly from: CommandLifecycleState;
    readonly to: CommandLifecycleState;
    readonly event: CommandLifecycleEvent;
    readonly at: string;
    readonly reason?: string | undefined;
}
export interface CommandLifecycleSnapshot {
    readonly commandId: string;
    readonly stage: string;
    readonly state: CommandLifecycleState;
    readonly createdAt: string;
    readonly updatedAt: string;
    readonly stopReason?: StopReason | undefined;
    readonly handoffReason?: HandoffReason | undefined;
    readonly history: readonly CommandLifecycleTransitionEntry[];
}
export interface LifecycleTransitionError {
    readonly code: "invalid-lifecycle-transition" | "terminal-state-immutable";
    readonly from: CommandLifecycleState;
    readonly event: CommandLifecycleEvent;
    readonly message: string;
}
export declare function isTerminalCommandState(state: CommandLifecycleState): state is CommandLifecycleTerminalState;
export declare function getAllowedCommandTransitions(state: CommandLifecycleState): readonly CommandLifecycleState[];
export declare function createCommandLifecycle(params: {
    readonly commandId: string;
    readonly stage: string;
    readonly createdAt: string;
}): CommandLifecycleSnapshot;
export declare function transitionCommandLifecycle(snapshot: CommandLifecycleSnapshot, transition: {
    readonly event: CommandLifecycleEvent;
    readonly at: string;
    readonly reason?: string | undefined;
    readonly stopReason?: StopReason | undefined;
    readonly handoffReason?: HandoffReason | undefined;
}): Result<CommandLifecycleSnapshot, LifecycleTransitionError>;
