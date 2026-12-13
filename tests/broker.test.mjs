import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBroker } from "../supabase/functions/_shared/broker.mjs";
import { sqliteStore, cookieIdentity } from "../broker/server.mjs";
import { fixture, origin, post } from "./broker-fixture.mjs";

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "drive-test-")),
    file = join(dir, "auth.sqlite");
  const { state, config } = fixture();
  let store,
    handler,
    cookie = "";
  function restart() {
    store?.close();
    store = sqliteStore(file);
    handler = createBroker({
      ...config,
      store,
      identity: cookieIdentity(origin, config.key),
    });
  }
  restart();
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function call(action, extra = {}, headers = {}) {
    const r = await post(handler, { action, ...extra }, { cookie, ...headers });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await r.text();
    assert.ok(!text.includes("server-only"));
    return { status: r.status, data: JSON.parse(text), set };
  }
  return { state, call, restart, file };
}
test("SQLite restart, PKCE, one-time state, scope and account isolation, refresh lease, invalid grant", async (t) => {
  const { state, call, restart, file } = setup(t);
  assert.equal((await call("token")).status, 401);
  assert.equal(
    (await call("start", {}, { origin: "https://other.invalid" })).status,
    403,
  );
  assert.equal((await call("start", {}, { "x-drive-sync": "" })).status, 403);
  const start = await call("start");
  assert.match(start.set, /HttpOnly; SameSite=Lax/);
  const params = new URL(start.data.url).searchParams;
  assert.equal(params.get("access_type"), "offline");
  const exchange = { code: "file", state: start.data.state };
  assert.equal(
    (await call("exchange", { ...exchange, state: "wrong" })).status,
    400,
  );
  assert.equal((await call("exchange", exchange)).status, 200);
  assert.equal(
    params.get("code_challenge"),
    createHash("sha256").update(state.verifier).digest("base64url"),
  );
  assert.equal((await call("exchange", exchange)).status, 400);
  restart();
  for (const secret of ["server-only", "short-lived", state.verifier])
    assert.equal(readFileSync(file).includes(secret), false);
  assert.equal((await call("token")).data.accessToken, "short-lived");
  assert.equal((await call("token", { accountId: "other" })).status, 403);
  assert.equal((await call("token", { scope: "write" })).status, 403);
  assert.equal((await call("token", { scope: "read" })).status, 401);
  const read = await call("start", { scope: "read" });
  state.account = "wrong";
  assert.equal(
    (
      await call("exchange", {
        scope: "read",
        state: read.data.state,
        code: "read",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("token", {}, { cookie: "drive_sync_local=tampered" })).status,
    401,
  );
  state.advance();
  const results = await Promise.all([call("token"), call("token")]);
  for (const result of results)
    assert.equal(result.data.accessToken, "renewed");
  assert.equal(state.refreshes, 1);
  state.invalid = true;
  state.advance();
  assert.equal((await call("token")).status, 401);
  assert.equal((await call("token")).status, 401);
  assert.equal(state.refreshes, 2);
});
test("disconnect deletes grants, revoke also contacts Google", async (t) => {
  const { state, call } = setup(t);
  for (const action of ["disconnect", "revoke"]) {
    const start = await call("start");
    assert.equal(
      (await call("exchange", { state: start.data.state, code: "file" }))
        .status,
      200,
    );
    const cookie = start.set.split(";")[0];
    assert.match((await call(action)).set, /Max-Age=0/);
    assert.equal((await call("token", {}, { cookie })).status, 401);
    assert.equal(
      state.revoked,
      action === "revoke" ? "server-only" : undefined,
    );
  }
});
test("a Google 401 refreshes only the rejected access token", async (t) => {
  const { state, call } = setup(t);
  const start = await call("start");
  await call("exchange", { state: start.data.state, code: "file" });
  const rejectedExpiry = String((await call("token")).data.expiresAt);
  state.advance(1000);
  assert.equal(
    (await call("token", { rejectedExpiry })).data.accessToken,
    "renewed",
  );
  assert.equal(
    (await call("token", { rejectedExpiry })).data.accessToken,
    "renewed",
  );
  assert.equal(state.refreshes, 1);
});
