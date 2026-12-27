import type { TraceContext } from "../kernel/index.ts";
export declare function parseTraceparent(raw: unknown): TraceContext | null;
export declare function isValidTraceparent(raw: unknown): raw is string;
export declare function deriveTraceContext(seed?: {
    readonly traceparent?: string | undefined;
    readonly runId?: string | undefined;
    readonly runAttempt?: number | undefined;
    readonly stage?: string | undefined;
    readonly legId?: string | undefined;
    readonly partitionId?: string | undefined;
    readonly deriveChildSpan?: boolean | undefined;
}): TraceContext;
export declare function buildTraceContext(params: {
    readonly runId: string;
    readonly runAttempt?: number | undefined;
    readonly stage?: string | undefined;
}): TraceContext;
