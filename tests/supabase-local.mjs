// Run against this project's isolated local Supabase stack only.
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseAuth } from "../dist/supabase.js";
import { GoogleBrowserAuth } from "../dist/index.js";
import { createBroker } from "../supabase/functions/_shared/broker.mjs";
import { supabaseStorage } from "../supabase/functions/_shared/supabase-store.mjs";
import { fixture, origin, post, scope, clientId } from "./broker-fixture.mjs";
const raw = execFileSync("supabase", ["status", "-o", "env"], {
  encoding: "utf8",
  stdio: ["ignore", "pipe", "pipe"],
});
const env = Object.fromEntries(
  raw
    .trim()
    .split("\n")
    .map((l) => {
      const i = l.indexOf("=");
      return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, "")];
    }),
);
const url = env.API_URL,
  publishableKey = env.PUBLISHABLE_KEY;
assert.equal(url, "http://127.0.0.1:57421");
const options = { auth: { persistSession: false, autoRefreshToken: false } };
const app = () => createClient(url, publishableKey, options);
const admin = createClient(url, env.SERVICE_ROLE_KEY, options);
const a = app(),
  b = app(),
  users = [];
const endpoint = url + "/functions/v1/drive-broker";
const { config, state } = fixture();
const storage = supabaseStorage(url, env.SERVICE_ROLE_KEY);
const newHandler = () => createBroker({ ...config, ...storage });
let handler = newHandler();
const native = globalThis.fetch;
const headers = async (client) => ({
  authorization:
    "Bearer " + (await client.auth.getSession()).data.session.access_token,
  apikey: publishableKey,
});
try {
  for (const client of [a, b]) {
    const { data, error } = await client.auth.signInAnonymously();
    assert.equal(error?.message, undefined);
    users.push(data.user.id);
  }
  const edge = (body, h) =>
    post(
      (req) =>
        native(endpoint, {
          method: "POST",
          headers: req.headers,
          body: req.body,
          duplex: "half",
        }),
      body,
      h,
    );
  if (process.argv.includes("--edge")) {
    const start = await edge({ action: "start" }, await headers(a));
    assert.equal(start.status, 200);
    assert.equal(
      new URL((await start.json()).url).searchParams.get("redirect_uri"),
      origin + "/drive-auth/callback",
    );
    assert.equal(
      (await edge({ action: "status" }, { apikey: publishableKey })).status,
      401,
    );
    assert.equal(
      (await edge({ action: "disconnect" }, await headers(a))).status,
      200,
    );
    console.log(
      "PASS local Edge Function, authenticated POST, missing JWT and disconnect",
    );
  }
  const authA = await headers(a);
  assert.equal(
    (
      await post(
        handler,
        { action: "status" },
        { authorization: "Bearer invalid" },
      )
    ).status,
    401,
  );
  const start = await post(handler, { action: "start" }, authA);
  assert.equal(start.status, 200);
  const pending = await start.json();
  const exchange = { action: "exchange", state: pending.state, code: "file" };
  assert.equal((await post(handler, exchange, await headers(b))).status, 400);
  assert.equal((await post(handler, exchange, authA)).status, 200);
  assert.equal(
    (
      await post(
        handler,
        { action: "token", owner_id: users[0] },
        await headers(b),
      )
    ).status,
    401,
  );
  for (const c of [a, b]) {
    const { error, data } = await c.from("drive_broker").select();
    assert.ok(error && !data);
  }
  const encrypted = await storage.store.get(users[0], "session");
  assert.ok(!encrypted.ciphertext.includes("server-only"));
  console.log(
    "PASS real Auth, isolated Postgres grants, blocked direct table access",
  );
  handler = newHandler();
  assert.ok(!(await a.auth.refreshSession()).error);
  assert.ok((await headers(a)).authorization !== authA.authorization);
  globalThis.fetch = (input, init) =>
    input === endpoint
      ? handler(
          new Request(input, { ...init, headers: { ...init.headers, origin } }),
        )
      : native(input, init);
  let active = a;
  const session = createSupabaseAuth({
    url,
    clientId,
    publishableKey,
    client: {
      get auth() {
        return active.auth;
      },
    },
  });
  const auth = new GoogleBrowserAuth(clientId, scope, undefined, session);
  assert.equal(await auth.getToken(false), "short-lived");
  state.advance();
  const result = await Promise.all([
    session.token(scope, false),
    session.token(scope, false),
  ]);
  assert.ok(
    result.every((r) => r.accessToken === "renewed") && state.refreshes === 1,
  );
  active = b;
  await assert.rejects(() => auth.getToken(false), {
    name: "AuthRequiredError",
  });
  await assert.rejects(() => session.token(scope, false), {
    name: "AuthRequiredError",
  });
  active = a;
  await session.disconnect();
  assert.ok(!(await storage.store.get(users[0], "session")));
  console.log(
    "PASS Supabase JS session renewal, broker cold start, Google refresh lease, user switch and disconnect",
  );
} finally {
  globalThis.fetch = native;
  for (const id of users) await admin.auth.admin.deleteUser(id);
}
