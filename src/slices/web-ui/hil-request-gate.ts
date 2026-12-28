import type http from "node:http";

import { isPlainObject, tryParseJson } from "../../shared/guards.ts";
import { isValidRepositoryName } from "./hil-validators.ts";
import type { HttpErrorCode } from "./http-errors.ts";
import { readBoundedBody, validateCsrfAndOrigin } from "./loopback-security.ts";

type HilRequestResult =
  | {
      readonly ok: true;
      readonly repository: string;
      readonly body: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: HttpErrorCode;
      readonly error: string;
      readonly hint?: string;
    };

const badRequest = (error: string): HilRequestResult => ({
  ok: false,
  status: 400,
  code: "BAD_REQUEST",
  error,
});

/** Check the CSRF token, origin, and body of a HIL POST, and return its body and repository. */
export async function readHilRequest(
  req: http.IncomingMessage,
  gate: {
    readonly port: number;
    readonly csrfToken: string;
    readonly maxBodyBytes: number;
    readonly requireJsonContentType: boolean;
    readonly repositoryKey?: "repository" | "repo";
  },
): Promise<HilRequestResult> {
  const auth = validateCsrfAndOrigin(req.headers, gate.port, gate.csrfToken);
  if (!auth.ok) {
    req.resume();
    return auth;
  }
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (gate.requireJsonContentType && contentType !== "application/json") {
    req.resume();
    return {
      ok: false,
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      error: "Unsupported Media Type (use application/json)",
      hint: 'Send header "Content-Type: application/json".',
    };
  }
  const bodyRes = await readBoundedBody(req, gate.maxBodyBytes);
  if (!bodyRes.ok) return bodyRes;
  const json = tryParseJson(bodyRes.body);
  if (!json.ok) return badRequest("Malformed JSON body");
  const body = json.value;
  if (!isPlainObject(body)) return badRequest("Request body must be a JSON object");
  const repository = body[gate.repositoryKey ?? "repository"];
  if (!isValidRepositoryName(repository)) {
    return badRequest("Invalid repository format (expected owner/repo)");
  }
  return { ok: true, repository, body };
}
