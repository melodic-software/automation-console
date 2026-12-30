import { type HilExecFileImpl, isValidRepositoryName } from "../hil-validators.ts";
import { describeBrokenGhOutput, isPlainObject, tryParseJson } from "../terminal-shared.ts";

const ENTITY_READ_TIMEOUT_MS = 15_000;
export const ENTITY_PAGE_SIZE = 100;

export interface EntityTarget {
  readonly kind: "pull_request" | "issue";
  readonly repository: string;
  readonly number: number;
}

export function isValidEntityTarget(target: EntityTarget): boolean {
  return (
    isValidRepositoryName(target.repository) &&
    Number.isSafeInteger(target.number) &&
    target.number > 0
  );
}

export async function readEntityJson<T = unknown>(
  execImpl: HilExecFileImpl,
  args: readonly string[],
): Promise<T> {
  const res = await execImpl("gh", args, { shell: false, timeout: ENTITY_READ_TIMEOUT_MS });
  const reply = tryParseJson(res?.stdout ?? "{}");
  if (!reply.ok) throw new Error(describeBrokenGhOutput(`gh ${args.slice(0, 2).join(" ")}`));
  return reply.value as T;
}

export async function readEntityNode(
  target: EntityTarget,
  query: string,
  execImpl: HilExecFileImpl,
  after?: string | null,
): Promise<Record<string, unknown> | null> {
  if (!isValidEntityTarget(target)) return null;
  const [owner, repo] = target.repository.split("/");
  const args = [
    "api",
    "graphql",
    "-f",
    `query=${query}`,
    "-f",
    `owner=${owner}`,
    "-f",
    `repo=${repo}`,
    "-F",
    `number=${target.number}`,
  ];
  if (after) args.push("-f", `after=${after}`);
  const parsed = await readEntityJson(execImpl, args);
  if (!isPlainObject(parsed) || !isPlainObject(parsed.data)) return null;
  const repository = parsed.data.repository;
  const field = target.kind === "pull_request" ? "pullRequest" : "issue";
  return isPlainObject(repository) && isPlainObject(repository[field]) ? repository[field] : null;
}
