import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldRunFullChecks } from "../scripts/classify-pr-event.ts";

test("same-repo labeled, unlabeled, and non-base edited pull_request events skip full checks", () => {
  assert.equal(
    shouldRunFullChecks({
      eventName: "pull_request",
      eventAction: "labeled",
      sameRepo: true,
      baseChanged: false,
    }),
    false,
  );
  assert.equal(
    shouldRunFullChecks({
      eventName: "pull_request",
      eventAction: "unlabeled",
      sameRepo: true,
      baseChanged: false,
    }),
    false,
  );
  assert.equal(
    shouldRunFullChecks({
      eventName: "pull_request",
      eventAction: "edited",
      sameRepo: true,
      baseChanged: false,
    }),
    false,
  );
});

test("code-bearing, base-changed, fork, push, and merge_group events run full checks", () => {
  assert.equal(
    shouldRunFullChecks({
      eventName: "pull_request",
      eventAction: "edited",
      sameRepo: true,
      baseChanged: true,
    }),
    true,
  );
  assert.equal(
    shouldRunFullChecks({
      eventName: "pull_request",
      eventAction: "labeled",
      sameRepo: false,
      baseChanged: false,
    }),
    true,
  );
  assert.equal(
    shouldRunFullChecks({
      eventName: "pull_request",
      eventAction: "synchronize",
      sameRepo: true,
      baseChanged: false,
    }),
    true,
  );
  assert.equal(
    shouldRunFullChecks({
      eventName: "push",
      eventAction: "",
      sameRepo: false,
      baseChanged: false,
    }),
    true,
  );
  assert.equal(
    shouldRunFullChecks({
      eventName: "merge_group",
      eventAction: "checks_requested",
      sameRepo: false,
      baseChanged: false,
    }),
    true,
  );
});
