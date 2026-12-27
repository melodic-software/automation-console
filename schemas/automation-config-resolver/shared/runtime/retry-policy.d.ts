export declare const DEFAULT_MAX_DELAY_MS = 60000;
export type HeaderSource = {
    get(name: string): string | null | undefined;
} | Readonly<Record<string, string | undefined>>;
export declare function readHeader(headers: HeaderSource | undefined, targetName: string): string | undefined;
export declare function parseRetryAfterMs(headers: HeaderSource | undefined, nowMs?: number): number | undefined;
export declare function parseRateLimitResetMs(headers: HeaderSource | undefined, nowMs?: number): number | undefined;
export declare function calculateBackoffMs(attempt: number, options?: {
    readonly baseDelayMs?: number | undefined;
    readonly maxDelayMs?: number | undefined;
    readonly jitterRatio?: number | undefined;
    readonly random?: (() => number) | undefined;
}): number;
export declare function isRetryableHttpStatus(status: number): boolean;
