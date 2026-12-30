import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_MAX_MEDIA_ARTIFACT_BYTES,
  type RunArtifactDescriptor,
  type RunArtifactsFetcher,
} from "../daemon/index.ts";
import { startDashboardServer } from "./dashboard-server.ts";
import { makeRepoSnapshot } from "./test-server.ts";

function buildStoredZip(
  files: ReadonlyArray<{ readonly name: string; readonly data: Uint8Array }>,
): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.from(file.data);
    const local = Buffer.alloc(30 + nameBuf.length + dataBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    dataBuf.copy(local, 30 + nameBuf.length);
    locals.push(local);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(dataBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, ...centrals, eocd]);
}

const FAKE_MP4 = Uint8Array.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00,
]);
const FAKE_PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);
const SAMPLE_SECRET = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;

test("media proxy serves ZIP entries, raw single-file MP4, Range 206/416, HEAD, secret scrub, and rejects invalid/oversized/cross-origin", async () => {
  const zipBytes = buildStoredZip([
    { name: "evidence/demo.mp4", data: FAKE_MP4 },
    { name: "evidence/shot.png", data: FAKE_PNG },
    { name: "report.md", data: Buffer.from(`# Report\nToken: ${SAMPLE_SECRET}\n`, "utf8") },
    { name: "evil.html", data: Buffer.from("<script>alert(1)</script>", "utf8") },
  ]);
  const descriptors: readonly RunArtifactDescriptor[] = [
    {
      id: 101,
      name: "evidence-bundle",
      sizeInBytes: zipBytes.byteLength,
      expired: false,
      createdAt: "2026-04-20T12:00:00Z",
      updatedAt: "2026-04-20T12:00:00Z",
    },
    {
      id: 202,
      name: "raw-demo.mp4",
      sizeInBytes: FAKE_MP4.byteLength,
      expired: false,
      createdAt: "2026-04-20T12:01:00Z",
      updatedAt: "2026-04-20T12:01:00Z",
    },
  ];
  const fetcher: RunArtifactsFetcher = {
    async listRunArtifacts(repo, runId) {
      assert.equal(repo, "acme/web");
      assert.equal(runId, "987654");
      return descriptors;
    },
    async downloadRunArtifact(_repo, artifactId) {
      if (artifactId === 101) return zipBytes;
      if (artifactId === 202) return FAKE_MP4;
      if (artifactId === 303) {
        throw new Error(
          `Binary download exceeds maximum size (${DEFAULT_MAX_MEDIA_ARTIFACT_BYTES} bytes)`,
        );
      }
      throw new Error("HTTP 404");
    },
  };

  const server = await startDashboardServer({
    getSnapshot: () => makeRepoSnapshot(["acme/web"]),
    fetchRunArtifacts: fetcher,
  });
  try {
    const authHeaders = { "x-console-token": server.csrfToken };

    const crossOrigin = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts`);
    assert.equal(crossOrigin.status, 403);

    const unmonitored = await fetch(`${server.url}/api/runs/other%2Frepo/987654/artifacts`, {
      headers: authHeaders,
    });
    assert.equal(unmonitored.status, 403);

    const listRes = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts`, {
      headers: authHeaders,
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      readonly repository: string;
      readonly runId: string;
      readonly artifacts: readonly RunArtifactDescriptor[];
    };
    assert.equal(listJson.repository, "acme/web");
    assert.equal(listJson.artifacts.length, 2);

    const rangeRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=evidence/demo.mp4`,
      { headers: { ...authHeaders, range: "bytes=4-7" } },
    );
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("content-type"), "video/mp4");
    assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
    assert.equal(rangeRes.headers.get("content-range"), `bytes 4-7/${FAKE_MP4.byteLength}`);
    assert.equal(rangeRes.headers.get("x-content-type-options"), "nosniff");
    assert.match(rangeRes.headers.get("content-security-policy") ?? "", /media-src 'self'/u);
    assert.deepEqual(new Uint8Array(await rangeRes.arrayBuffer()), FAKE_MP4.slice(4, 8));

    const badRange = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=evidence/demo.mp4`,
      { headers: { ...authHeaders, range: "bytes=500-600" } },
    );
    assert.equal(badRange.status, 416);

    const headRes = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts/202/media`, {
      method: "HEAD",
      headers: authHeaders,
    });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.headers.get("content-type"), "video/mp4");
    assert.equal(headRes.headers.get("content-length"), String(FAKE_MP4.byteLength));
    assert.equal((await headRes.arrayBuffer()).byteLength, 0);

    const rawRes = await fetch(`${server.url}/api/runs/acme%2Fweb/987654/artifacts/202/media`, {
      headers: authHeaders,
    });
    assert.equal(rawRes.status, 200);
    assert.equal(rawRes.headers.get("content-type"), "video/mp4");
    assert.deepEqual(new Uint8Array(await rawRes.arrayBuffer()), FAKE_MP4);

    const mdRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=report.md`,
      { headers: authHeaders },
    );
    assert.equal(mdRes.status, 200);
    const mdText = await mdRes.text();
    assert.equal(mdText.includes(SAMPLE_SECRET), false);
    assert.match(mdText, /# Report/u);

    const evilRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=evil.html`,
      { headers: authHeaders },
    );
    assert.equal(evilRes.status, 415);

    const traversalRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/101/media?entry=../etc/passwd`,
      { headers: authHeaders },
    );
    assert.equal(traversalRes.status, 400);

    const oversizedRes = await fetch(
      `${server.url}/api/runs/acme%2Fweb/987654/artifacts/303/media`,
      { headers: authHeaders },
    );
    assert.equal(oversizedRes.status, 413);
  } finally {
    await server.close();
  }
});
