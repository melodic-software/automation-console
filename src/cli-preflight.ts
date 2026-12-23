import { parseMonitorCliArgs, VERSION } from "./cli-args.ts";
import {
  renderCommandHelp,
  renderRootHelp,
  resolveCommandSpec,
  validateCommandFlags,
} from "./cli-commands.ts";
import type { CliCommandResult } from "./cli-serve.ts";

export function resolveCliInvocation(argv: readonly string[]) {
  const finish = (exitCode: number, stdout: string, stderr = "") => ({
    result: { exitCode, stdout, stderr } satisfies CliCommandResult,
  });
  const { values, positionals } = parseMonitorCliArgs(argv);
  if (values.version) return finish(0, `${VERSION}\n`);

  const command = positionals[0];
  if (!command) return values.help ? finish(0, renderRootHelp()) : finish(2, "", renderRootHelp());

  const spec = resolveCommandSpec(command);
  if (!spec) return finish(2, "", `Unknown command: ${command}\n\n${renderRootHelp()}`);
  if (values.help) return finish(0, renderCommandHelp(spec));
  validateCommandFlags(spec, argv);
  return { values, spec };
}
