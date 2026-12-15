/** Shared test doubles. Not imported by production modules. */

export function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function emptyResponse({ status = 200, headers = {} } = {}) {
  return new Response(null, { status, headers });
}

export function recordingFetch(routes) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const entry = { url: String(url), method: options.method ?? "GET", headers: options.headers ?? {}, body: options.body ?? null };
    calls.push(entry);
    for (const route of routes) {
      if (route.match(entry)) return route.respond(entry);
    }
    throw new Error(`No mock route for ${entry.method} ${entry.url}`);
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

export const tiktokTokenPayload = {
  access_token: "act.tiktok-access-token-1234567890",
  refresh_token: "rft.tiktok-refresh-token-1234567890",
  expires_in: 86_400,
  open_id: "open-123",
  scope: "user.info.basic,video.publish,video.upload",
  token_type: "Bearer",
};
