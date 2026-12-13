// Shared by the single-node SQLite server and the Supabase Edge Function.
const scopes = {
  file: "https://www.googleapis.com/auth/drive.file",
  read: "https://www.googleapis.com/auth/drive.readonly",
  write: "https://www.googleapis.com/auth/drive",
};
const enc = new TextEncoder();
const b64 = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
const unb64 = (str) =>
  Uint8Array.from(atob(str.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
export const nonce = () => b64(crypto.getRandomValues(new Uint8Array(32)));
const lifetime = 30 * 24 * 3600 * 1000;
class Failure extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function fail(status, message) {
  throw new Failure(status, message);
}
const expired = () => fail(401, "Reconnect Google Drive.");
const changed = () => fail(409, "Connection changed. Please retry.");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function createBroker({
  origin,
  redirectUri = origin + "/drive-auth/callback",
  clientId,
  secret,
  key,
  allowed = "file",
  store,
  identity,
  googleFetch = fetch,
  now = Date.now,
}) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    (url.protocol !== "https:" &&
      !["localhost", "127.0.0.1"].includes(url.hostname))
  )
    throw Error("Use an exact HTTPS origin or localhost.");
  if (
    new URL(redirectUri).origin !== origin ||
    !clientId ||
    !secret ||
    !/^[a-f0-9]{64}$/i.test(key)
  )
    throw Error("Check broker client, secret, callback and 32-byte hex key.");
  const encryption = crypto.subtle.importKey(
    "raw",
    Uint8Array.from(key.match(/../g), (x) => parseInt(x, 16)),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
  async function crypt(owner, slot, value, encrypt) {
    const iv = encrypt
      ? crypto.getRandomValues(new Uint8Array(12))
      : unb64(value.split(".")[0]);
    const params = {
      name: "AES-GCM",
      iv,
      additionalData: enc.encode(
        JSON.stringify([origin, clientId, owner, slot]),
      ),
    };
    if (encrypt)
      return (
        b64(iv) +
        "." +
        b64(
          new Uint8Array(
            await crypto.subtle.encrypt(
              params,
              await encryption,
              enc.encode(JSON.stringify(value)),
            ),
          ),
        )
      );
    return JSON.parse(
      new TextDecoder().decode(
        await crypto.subtle.decrypt(
          params,
          await encryption,
          unb64(value.split(".")[1]),
        ),
      ),
    );
  }
  async function load(owner, slot) {
    const row = await store.get(owner, slot);
    if (!row) return null;
    if (row.expires <= now()) {
      await store.drop(owner, slot, row.version);
      return null;
    }
    return { ...row, data: await crypt(owner, slot, row.ciphertext, false) };
  }
  async function save(owner, slot, data, old, ttl = lifetime) {
    const row = {
      ciphertext: await crypt(owner, slot, data, true),
      version: crypto.randomUUID(),
      expires: now() + ttl,
    };
    return (await store.put(owner, slot, row, old?.version))
      ? { ...row, data }
      : null;
  }
  async function google(params, scope) {
    const r = await googleFetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: secret,
        ...params,
      }),
      signal: AbortSignal.timeout(12000),
    });
    const token = await r.json();
    if (token.error === "invalid_grant") expired();
    if (!r.ok || !token.access_token || !(Number(token.expires_in) > 0))
      fail(
        502,
        "Google token request failed. Check server credentials and callback URL.",
      );
    const granted = token.scope?.split(" ");
    if (
      (!granted && params.code) ||
      (granted &&
        (!granted.includes(scopes[scope]) ||
          Object.values(scopes).some(
            (other) => other !== scopes[scope] && granted.includes(other),
          )))
    )
      fail(403, "Google did not grant the requested Drive scope.");
    return {
      token: token.access_token,
      expires: now() + token.expires_in * 1000,
      refresh: token.refresh_token,
    };
  }
  async function account(token) {
    const r = await googleFetch(
      "https://www.googleapis.com/drive/v3/about?fields=user(permissionId)",
      {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!r.ok) fail(403, "Unable to verify Google Drive account.");
    const id = (await r.json()).user?.permissionId;
    if (!id) fail(403, "No Drive account ID.");
    return id;
  }
  async function execute(
    owner,
    {
      action,
      scope = "file",
      state,
      code,
      accountId,
      rejectedExpiry,
      clientId: expected,
    },
  ) {
    if (expected !== clientId)
      fail(400, "Google client does not match the broker.");
    if (
      typeof scope !== "string" ||
      !Object.hasOwn(scopes, scope) ||
      !allowed.split(",").includes(scope)
    )
      fail(403, "Drive scope disabled on this server.");
    let session = await load(owner, "session");
    if (action === "status")
      return {
        connected: !!session?.data.grants[scope],
        accountId: session?.data.accountId,
      };
    if (action === "disconnect" || action === "revoke") {
      await store.clear(owner);
      if (action === "revoke" && session) {
        const grant = Object.values(session.data.grants)[0];
        if (grant) {
          const r = await googleFetch("https://oauth2.googleapis.com/revoke", {
            method: "POST",
            body: new URLSearchParams({ token: grant.refresh }),
            signal: AbortSignal.timeout(10000),
          });
          if (!r.ok)
            fail(
              502,
              "Local credentials removed. Check revocation in your Google account.",
            );
        }
      }
      return { disconnected: true };
    }
    if (action === "start") {
      // Create a generation before issuing a code. Disconnect invalidates any in-flight exchange.
      if (!session) {
        session = await save(owner, "session", { grants: {} }, null, 600000);
        if (!session) changed();
      }
      const verifier = nonce(),
        state = nonce(),
        prev = await load(owner, "pending");
      if (
        !(await save(
          owner,
          "pending",
          {
            verifier,
            state,
            scope,
            accountId: session?.data.accountId || accountId,
          },
          prev,
          600000,
        ))
      )
        changed();
      const challenge = b64(
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", enc.encode(verifier)),
        ),
      );
      const options = new URLSearchParams({
        client_id: clientId,
        response_type: "code",
        redirect_uri: redirectUri,
        access_type: "offline",
        scope: scopes[scope],
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
        prompt: "consent select_account",
        include_granted_scopes: "false",
      });
      return {
        url: "https://accounts.google.com/o/oauth2/v2/auth?" + options,
        state,
      };
    }
    if (action === "exchange") {
      const pending = await load(owner, "pending");
      if (
        !session ||
        !pending ||
        state !== pending.data.state ||
        scope !== pending.data.scope ||
        typeof code !== "string" ||
        !code ||
        code.length > 4096 ||
        !(await store.drop(owner, "pending", pending.version))
      )
        fail(400, "Invalid or expired sign-in. Please retry.");
      const grant = await google(
        {
          code,
          grant_type: "authorization_code",
          code_verifier: pending.data.verifier,
          redirect_uri: redirectUri,
        },
        scope,
      );
      const id = await account(grant.token);
      if (
        (pending.data.accountId && id !== pending.data.accountId) ||
        (session.data.accountId && session.data.accountId !== id)
      )
        fail(403, "Choose the same Google account used to connect.");
      grant.refresh ||= session?.data.grants[scope]?.refresh;
      if (!grant.refresh)
        fail(409, "No offline grant. Reconnect and approve offline access.");
      if (
        !(await save(
          owner,
          "session",
          {
            accountId: id,
            grants: { ...session?.data.grants, [scope]: grant },
          },
          session,
        ))
      )
        changed();
      return { connected: true, accountId: id };
    }
    if (action !== "token") fail(400, "Unknown operation.");
    // A versioned lease coalesces simultaneous refreshes, including across Edge isolates.
    for (let i = 0; i < 65; i++) {
      const row = i ? await load(owner, "session") : session;
      const grant = row?.data.grants[scope];
      if (!grant) expired();
      if (accountId && row.data.accountId !== accountId)
        fail(403, "Drive account changed. Reconnect.");
      if (
        grant.expires > now() + 60000 &&
        String(grant.expires) !== rejectedExpiry
      )
        return {
          accessToken: grant.token,
          expiresAt: grant.expires,
          accountId: row.data.accountId,
        };
      if (row.data.lease > now()) {
        await sleep(200);
        continue;
      }
      const lock = await save(
        owner,
        "session",
        { ...row.data, lease: now() + 15000 },
        row,
      );
      if (!lock) continue;
      try {
        const next = await google(
          { grant_type: "refresh_token", refresh_token: grant.refresh },
          scope,
        );
        next.refresh ||= grant.refresh;
        row.data.grants[scope] = next;
        row.data.lease = 0;
        if (!(await save(owner, "session", row.data, lock))) changed();
        return {
          accessToken: next.token,
          expiresAt: next.expires,
          accountId: row.data.accountId,
        };
      } catch (e) {
        if (e.status === 401 || e.status === 403) delete row.data.grants[scope];
        row.data.lease = 0;
        if (Object.keys(row.data.grants).length)
          await save(owner, "session", row.data, lock);
        else await store.drop(owner, "session", lock.version);
        throw e;
      }
    }
    changed();
  }
  return async (request) => {
    const headers = new Headers({
      "cache-control": "no-store",
      vary: "Origin",
      "x-content-type-options": "nosniff",
    });
    try {
      if (request.headers.get("origin") !== origin) fail(403, "Origin denied.");
      headers.set("access-control-allow-origin", origin);
      headers.set(
        "access-control-allow-headers",
        "authorization, apikey, content-type, x-drive-sync",
      );
      headers.set("access-control-allow-methods", "POST, OPTIONS");
      if (request.method === "OPTIONS")
        return new Response(null, { status: 204, headers });
      if (
        request.method !== "POST" ||
        request.headers.get("x-drive-sync") !== "1" ||
        !request.headers.get("content-type")?.startsWith("application/json")
      )
        fail(403, "Invalid request.");
      const raw = await request.text();
      if (raw.length > 8192) fail(413, "Request too large.");
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        fail(400, "Invalid request.");
      }
      if (!body || typeof body.action !== "string")
        fail(400, "Invalid request.");
      const owner = await identity(request, headers, body.action);
      if (!owner) expired();
      return Response.json(await execute(owner, body), { headers });
    } catch (e) {
      if (e instanceof Failure)
        return Response.json(
          { error: e.message },
          { status: e.status, headers },
        );
      return Response.json(
        { error: "Drive broker unavailable. Check server configuration." },
        { status: 503, headers },
      );
    }
  };
}
