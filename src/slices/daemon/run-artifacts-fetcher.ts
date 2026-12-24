import { DEFAULT_MAX_MEDIA_ARTIFACT_BYTES } from "./github-binary-download.ts";
import type { GitHubEtagClient } from "./github-etag-client.ts";

export interface RunArtifactDescriptor {
  readonly id: number;
  readonly name: string;
  readonly sizeInBytes: number;
  readonly expired: boolean;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

export interface RunArtifactsFetcher {
  readonly listRunArtifacts: (
    repository: string,
    runId: string,
  ) => Promise<readonly RunArtifactDescriptor[]>;
  readonly downloadRunArtifact: (repository: string, artifactId: number) => Promise<Uint8Array>;
}

const VALID_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/u;
const VALID_RUN_ID_RE = /^\d{1,20}$/u;

function splitValidRepo(repository: string): readonly [string, string] | null {
  if (!VALID_REPO_RE.test(repository) || repository.includes("..")) return null;
  const [owner, repo] = repository.split("/");
  return owner && repo ? [owner, repo] : null;
}

function normalizeArtifactDescriptor(raw: Record<string, unknown>): RunArtifactDescriptor | null {
  const id = typeof raw.id === "number" && Number.isSafeInteger(raw.id) && raw.id > 0 ? raw.id : 0;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (id <= 0 || !name) return null;
  const size =
    typeof raw.size_in_bytes === "number" && Number.isFinite(raw.size_in_bytes)
      ? Math.max(0, Math.trunc(raw.size_in_bytes))
      : 0;
  return Object.freeze({
    id,
    name,
    sizeInBytes: size,
    expired: Boolean(raw.expired),
    createdAt: typeof raw.created_at === "string" ? raw.created_at : null,
    updatedAt: typeof raw.updated_at === "string" ? raw.updated_at : null,
  });
}

export function createGitHubRunArtifactsFetcher(
  client: GitHubEtagClient,
  options?: { readonly maxMediaBytes?: number },
): RunArtifactsFetcher {
  const maxMediaBytes = Math.max(1024, options?.maxMediaBytes ?? DEFAULT_MAX_MEDIA_ARTIFACT_BYTES);

  async function listRunArtifacts(
    repository: string,
    runId: string,
  ): Promise<readonly RunArtifactDescriptor[]> {
    const parts = splitValidRepo(repository);
    if (!parts || !VALID_RUN_ID_RE.test(runId)) return Object.freeze([]);
    const [owner, repo] = parts;
    const res = await client.getJson<{ artifacts?: Record<string, unknown>[] }>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${encodeURIComponent(runId)}/artifacts?per_page=100`,
    );
    const items = Array.isArray(res.data?.artifacts) ? res.data.artifacts : [];
    const out: RunArtifactDescriptor[] = [];
    for (const raw of items) {
      if (!raw || typeof raw !== "object") continue;
      const normalized = normalizeArtifactDescriptor(raw);
      if (normalized) out.push(normalized);
    }
    return Object.freeze(out);
  }

  async function downloadRunArtifact(repository: string, artifactId: number): Promise<Uint8Array> {
    const parts = splitValidRepo(repository);
    if (!parts || !Number.isSafeInteger(artifactId) || artifactId <= 0) {
      throw new RangeError("Invalid repository or artifact ID for media download");
    }
    if (typeof client.downloadBinary !== "function") {
      throw new Error("Artifact binary download is not supported by this GitHub client");
    }
    const [owner, repo] = parts;
    return client.downloadBinary(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/artifacts/${artifactId}/zip`,
      { maxBytes: maxMediaBytes },
    );
  }

  return Object.freeze({ listRunArtifacts, downloadRunArtifact });
}
