import { type AutomationSpanAttributeInput, type OtlpKeyValue, type OtlpSpanAttributes, type OtlpSpanRecord, type TelemetryPrimitive } from "../kernel/index.ts";
export declare const SECRET_LIKE_PATTERN: RegExp;
export declare function sanitizeCredentialName(raw: unknown): string;
export declare function sanitizeClosedToken<T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T;
export declare function toNonNegativeInt(value: number): number;
export type SpanAttributeDraft = Record<string, TelemetryPrimitive>;
export declare function buildAutomationSpanAttributes(input: AutomationSpanAttributeInput, options?: {
    readonly sanitizeHarnessProblems?: ((problems: readonly string[] | undefined) => readonly string[] | undefined) | undefined;
}): OtlpSpanAttributes;
export declare function toOtlpAttributes(attrs: OtlpSpanAttributes): readonly OtlpKeyValue[];
export declare function buildOtlpSpanRecord(params: {
    readonly traceparent: string;
    readonly parentSpanId?: string | undefined;
    readonly spanName: string;
    readonly startTimeUnixNano: bigint | string;
    readonly endTimeUnixNano: bigint | string;
    readonly statusCode: "OK" | "ERROR" | "UNSET";
    readonly statusMessage?: string | undefined;
    readonly attributes: OtlpSpanAttributes;
    readonly serviceName?: string | undefined;
    readonly scopeName?: string | undefined;
    readonly version?: string | undefined;
}): OtlpSpanRecord;
