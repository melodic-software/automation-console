import process from "node:process";

import { resolveCliInvocation } from "./cli-preflight.ts";
import type { CliCommandResult } from "./cli-serve.ts";
import { errorMessage } from "./shared/guards.ts";

export async function runConsoleCliProcess(argv: readonly string[]): Promise<void> {
  try {
    const invocation = resolveCliInvocation(argv);
    const result: CliCommandResult =
      "result" in invocation ? invocation.result : await (await import("./cli.ts")).runCli(argv);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    process.exitCode = result.exitCode;
    const closeServer = result.close;
    if (closeServer) {
      const shutdown = () => {
        void closeServer().finally(() => {
          process.exit(0);
        });
      };
      process.once("SIGINT", shutdown);
      process.once("SIGTERM", shutdown);
    }
  } catch (error) {
    process.stderr.write(`automation-console: ${errorMessage(error)}\n`);
    process.exitCode = 1;
  }
}
