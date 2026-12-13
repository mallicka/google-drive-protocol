import assert from "node:assert/strict";
export const origin = "http://localhost:5176",
  clientId = "test.apps.googleusercontent.com";
export const scope = "https://www.googleapis.com/auth/drive.file";
export function fixture() {
  let now = Date.now();
  const state = {
    refreshes: 0,
    account: "member",
    invalid: false,
    advance(ms = 3600000) {
      now += ms;
    },
  };
  const config = {
    origin,
    clientId,
    secret: "test",
    key: "31".repeat(32),
    allowed: "file,read",
    now: () => now,
    async googleFetch(url, { body }) {
      if (url.includes("/about"))
        return Response.json({ user: { permissionId: state.account } });
      if (url.endsWith("/revoke")) {
        state.revoked = body.get("token");
        return Response.json({});
      }
      assert.equal(url, "https://oauth2.googleapis.com/token");
      if (body.has("code")) {
        assert.equal(body.get("redirect_uri"), origin + "/drive-auth/callback");
        state.verifier = body.get("code_verifier");
        return Response.json({
          access_token: "short-lived",
          refresh_token: "server-only",
          expires_in: 3600,
          scope:
            body.get("code") === "read"
              ? scope.replace(".file", ".readonly")
              : scope,
        });
      }
      assert.equal(body.get("refresh_token"), "server-only");
      state.refreshes++;
      if (state.invalid)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({ access_token: "renewed", expires_in: 3600 });
    },
  };
  return { state, config };
}
export function post(handler, body, headers = {}) {
  return handler(
    new Request(origin + "/drive-auth", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/json",
        "x-drive-sync": "1",
        ...headers,
      },
      body: JSON.stringify({ clientId, ...body }),
    }),
  );
}
