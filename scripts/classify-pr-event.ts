import { appendFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

export interface ClassifyPrEventInput {
  readonly eventName: string;
  readonly eventAction: string;
  readonly sameRepo: boolean;
  readonly baseChanged: boolean;
}

export function shouldRunFullChecks(input: ClassifyPrEventInput): boolean {
  if (input.eventName !== "pull_request" || !input.sameRepo) {
    return true;
  }
  if (input.eventAction === "labeled" || input.eventAction === "unlabeled") {
    return false;
  }
  if (input.eventAction === "edited" && !input.baseChanged) {
    return false;
  }
  return true;
}

export function main(env: NodeJS.ProcessEnv = process.env): void {
  const runFull = shouldRunFullChecks({
    eventName: env.EVENT_NAME ?? "",
    eventAction: env.EVENT_ACTION ?? "",
    sameRepo: env.SAME_REPO === "true",
    baseChanged: env.BASE_CHANGED === "true",
  });
  const line = `run-full=${runFull ? "true" : "false"}\n`;
  if (env.GITHUB_OUTPUT) {
    appendFileSync(env.GITHUB_OUTPUT, line, "utf8");
  } else {
    process.stdout.write(line);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main();
}
