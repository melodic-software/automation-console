export declare const MAX_ALLOWED_PREFETCH_HOSTS = 20;
export declare const MIN_PREFETCH_HOST_LENGTH = 4;
export declare const MAX_PREFETCH_HOST_LENGTH = 253;
export declare const ALLOWED_PREFETCH_HOST_PATTERN_SOURCE = "^(?!raw\\.githubusercontent\\.com$)(?!(?:[a-z0-9-]+\\.)*(?:localhost|local|localdomain|internal|lan|arpa|home|intranet|corp|private|invalid|nip\\.io|sslip\\.io|xip\\.io)$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z]{2,63}$";
export declare function isValidAllowedPrefetchHost(value: unknown): value is string;
