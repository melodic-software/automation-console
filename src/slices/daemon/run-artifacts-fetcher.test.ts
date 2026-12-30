import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_MAX_MEDIA_ARTIFACT_BYTES } from "./github-binary-download.ts";
import { createGitHubRunArtifactsFetcher } from "./run-artifacts-fetcher.ts";

const FAKE_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

test("createGitHubRunArtifactsFetcher passes 50 MiB cap to downloadBinary and parses artifact list", async () => {
  let seenMaxBytes: number | undefined;
  let seenDownloadUrl = "";
  const fetcher = createGitHubRunArtifactsFetcher({
    async getJson(url: string) {
      assert.equal(url, "/repos/acme/web/actions/runs/555/artifacts?per_page=100");
      return {
        data: {
          artifacts: [
            {
              id: 77,
              name: "video-artifact",
              size_in_bytes: 1234,
              expired: false,
              created_at: "2026-04-20T00:00:00Z",
              updated_at: "2026-04-20T00:00:00Z",
            },
          ],
        },
      };
    },
    async downloadBinary(url: string, options?: { readonly maxBytes?: number }) {
      seenDownloadUrl = url;
      seenMaxBytes = options?.maxBytes;
      return FAKE_PNG;
    },
  } as unknown as Parameters<typeof createGitHubRunArtifactsFetcher>[0]);
  const list = await fetcher.listRunArtifacts("acme/web", "555");
  assert.equal(list.length, 1);
  assert.equal(list[0]?.id, 77);
  assert.equal(list[0]?.name, "video-artifact");
  const data = await fetcher.downloadRunArtifact("acme/web", 77);
  assert.equal(seenDownloadUrl, "/repos/acme/web/actions/artifacts/77/zip");
  assert.equal(seenMaxBytes, DEFAULT_MAX_MEDIA_ARTIFACT_BYTES);
  assert.deepEqual(data, FAKE_PNG);
});
