export const REDACTED_VALUE = "[REDACTED]";

const TEXT_SECRET_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:gh[pousr]_[A-Za-z0-9_]{4,}|github_pat_[A-Za-z0-9_]{4,})\b/gu, REDACTED_VALUE],
  [/(\bBearer(?:[ \t]|\\[tr])+)[A-Za-z0-9._~+/=-]{4,}/giu, `$1${REDACTED_VALUE}`],
  [/(\bBasic(?:[ \t]|\\[tr])+)[A-Za-z0-9+/=]{4,}/giu, `$1${REDACTED_VALUE}`],
  [/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{6,}\b/gu, REDACTED_VALUE],
  [/\bAIza[0-9A-Za-z_-]{12,}\b/gu, REDACTED_VALUE],
  [/\bAKIA[0-9A-Z]{12,}\b/gu, REDACTED_VALUE],
  [/(\bx-access-token:\s*)[^\s"'\\@]+/giu, `$1${REDACTED_VALUE}`],
  [/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*\.[A-Za-z0-9_.-]*/gu, REDACTED_VALUE],
  [/\bya29\.[A-Za-z0-9._-]{12,}/gu, REDACTED_VALUE],
  [/\bx(?:ox[abeoprs]|app)-[A-Za-z0-9-]{10,}/gu, REDACTED_VALUE],
  [/((?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^:\s/@"']+:)[^\s/@"']+@/giu, `$1${REDACTED_VALUE}@`],
];

export function scrubSecretText(text: string): string {
  let out = text;
  for (const [pattern, replacement] of TEXT_SECRET_PATTERNS) {
    out = out.replaceAll(pattern, replacement);
  }
  return out;
}
