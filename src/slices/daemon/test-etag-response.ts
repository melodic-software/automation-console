export function etagJsonResponse(
  init: RequestInit | undefined,
  etag: string,
  body: unknown,
): Response {
  const isKnownToClient = new Headers(init?.headers).get("if-none-match") === etag;
  return isKnownToClient
    ? new Response(null, { status: 304, headers: { etag } })
    : Response.json(body, { headers: { etag } });
}
