/** Structured error returned by capability port operations. */
export interface PortError {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean;
  readonly cause?: string;
}

/** Discriminated result type returned by all capability port operations. */
export type PortResult<T, E = PortError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

/** Freshness state of a collected observation payload. */
export type ObservationFreshness = "fresh" | "cached" | "stale" | "unavailable";

/** Universal wrapper around collected inbound observations. */
export interface ObservationEnvelope<T> {
  readonly source: string;
  readonly observedAt: string;
  readonly freshness: ObservationFreshness;
  readonly data: T;
  readonly fromCache?: boolean;
  readonly warning?: string;
  readonly ttlMs?: number;
}

/** Context passed to a data source collector invocation. */
export interface DataSourceCollectContext {
  readonly observedAt: string;
  readonly signal?: AbortSignal;
  readonly forceRefresh?: boolean;
}

/** Zero-I/O capability port implemented by inbound data source collectors. */
export interface DataSourceCollector<T> {
  readonly sourceId: string;
  readonly collect: (ctx: DataSourceCollectContext) => Promise<PortResult<ObservationEnvelope<T>>>;
}

/** Construct a frozen successful PortResult. */
export function okPortResult<T>(value: T): PortResult<T, never> {
  return Object.freeze({ ok: true as const, value });
}

/** Construct a frozen failed PortResult. */
export function errPortResult<E = PortError>(error: E): PortResult<never, E> {
  return Object.freeze({ ok: false as const, error });
}

/** Construct a frozen ObservationEnvelope. */
export function createObservationEnvelope<T>(
  input: ObservationEnvelope<T>,
): ObservationEnvelope<T> {
  return Object.freeze({ ...input });
}
