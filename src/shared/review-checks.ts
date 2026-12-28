import type { PrSnapshotIR } from "./contracts/index.ts";
import { isPlainObject } from "./guards.ts";

const REVIEW_CHECK_NAMES = [
  [
    "semanticClassifier",
    /(?:^|\/\s*)(?:semantic[-_ ]?classifier|assess merge risk)(?:$|\s*\/|\s+\()/iu,
  ],
  ["spec-verify", /(?:^|\/\s*)(?:spec-verify|verify spec)(?:$|\s*\/|\s+\()/iu],
] as const;

type ReviewCheck = (typeof REVIEW_CHECK_NAMES)[number][0];
export type ReviewCheckCounts = Readonly<Partial<Record<ReviewCheck, number>>>;

export function sanitizeReviewChecks(raw: unknown) {
  if (!isPlainObject(raw)) return {};
  const counts: Partial<Record<ReviewCheck, number>> = {};
  for (const [name] of REVIEW_CHECK_NAMES) {
    const count = raw[name];
    if (typeof count === "number" && Number.isSafeInteger(count) && count > 0) counts[name] = count;
  }
  return Object.keys(counts).length ? { reviewCheckCounts: Object.freeze(counts) } : {};
}

export function observedReviewChecks(prs: readonly PrSnapshotIR[]) {
  const counts: Partial<Record<ReviewCheck, number>> = {};
  for (const pr of prs) {
    for (const check of pr.checks) {
      if (check.state === "SKIPPED") continue;
      const match = REVIEW_CHECK_NAMES.find(([, pattern]) => pattern.test(check.name.trim()));
      if (match) counts[match[0]] = (counts[match[0]] ?? 0) + 1;
    }
  }
  return sanitizeReviewChecks(counts);
}
