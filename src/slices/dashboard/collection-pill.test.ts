import assert from "node:assert/strict";
import { test } from "node:test";

import type { CollectionStatus } from "../../shared/collection-status.ts";
import { sanitizeCollectorMetadata } from "./sanitize-conventions.ts";
import { collectionPill } from "./shell.ts";

const BASE: CollectionStatus = {
  state: "active",
  enabled: true,
  pollIntervalMs: 300_000,
  budgetReserve: 0,
  source: "config",
  message: "",
};

function pillFor(collection: CollectionStatus): string {
  const meta = sanitizeCollectorMetadata({ discoveryMode: "org", errors: [], collection });
  return collectionPill(meta.collection ?? null).pillText;
}

test("topbar pill shows the effective interval while event-driven push is active", () => {
  assert.equal(pillFor({ ...BASE, effectivePollIntervalMs: 900_000 }), "Live · 900s");
});

test("topbar pill falls back to the base interval without an effective one", () => {
  assert.equal(pillFor(BASE), "Live · 300s");
});
