interface PortError {
  readonly code: string;
  readonly message: string;
  readonly retryable?: boolean;
  readonly cause?: string;
}

export type PortResult<T, E = PortError> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: E };

type ObservationFreshness = "fresh" | "cached" | "stale" | "unavailable";

export interface ObservationEnvelope<T> {
  readonly source: string;
  readonly observedAt: string;
  readonly freshness: ObservationFreshness;
  readonly data: T;
  readonly fromCache?: boolean;
  readonly warning?: string;
  readonly ttlMs?: number;
}

export interface DataSourceCollectContext {
  readonly observedAt: string;
  readonly signal?: AbortSignal;
  readonly forceRefresh?: boolean;
}

export interface DataSourceCollector<T> {
  readonly sourceId: string;
  readonly collect: (ctx: DataSourceCollectContext) => Promise<PortResult<ObservationEnvelope<T>>>;
}

export function okPortResult<T>(value: T): PortResult<T, never> {
  return Object.freeze({ ok: true as const, value });
}

export function errPortResult<E = PortError>(error: E): PortResult<never, E> {
  return Object.freeze({ ok: false as const, error });
}

export function createObservationEnvelope<T>(
  input: ObservationEnvelope<T>,
): ObservationEnvelope<T> {
  return Object.freeze({ ...input });
}
