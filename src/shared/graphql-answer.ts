import { asObj } from "./telemetry-usage.ts";

export function readGraphqlData(answer: unknown, host: string): Record<string, unknown> {
  const envelope = asObj(answer);
  if (Array.isArray(envelope?.errors) && envelope.errors.length > 0) {
    const messages = envelope.errors.map((entry) => {
      const message = asObj(entry)?.message;
      return (typeof message === "string" && message.trim()) || "unknown";
    });
    throw new Error(`GitHub GraphQL error: ${messages.join("; ")}`);
  }
  const data = asObj(envelope?.data);
  if (!data) {
    throw new Error(
      `GitHub GraphQL answer has no data object. Fix: set ${host} to a GitHub server and remove any proxy that answers in its place. Not a fix: sending the same request again`,
    );
  }
  return data;
}
