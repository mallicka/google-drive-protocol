import { createServer } from "node:http";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { createBroker, nonce } from "../supabase/functions/_shared/broker.mjs";

export function sqliteStore(path) {
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS credentials (owner TEXT NOT NULL,slot TEXT NOT NULL,ciphertext TEXT NOT NULL,expires INTEGER NOT NULL,version TEXT NOT NULL,PRIMARY KEY(owner,slot)); CREATE INDEX IF NOT EXISTS expiry ON credentials(expires)",
  );
  const prune = () =>
    db.prepare("DELETE FROM credentials WHERE expires <= ?").run(Date.now());
  prune();
  const timer = setInterval(prune, 3600000);
  timer.unref();
  return {
    get: (owner, slot) =>
      db
        .prepare("SELECT * FROM credentials WHERE owner=? AND slot=?")
        .get(owner, slot),
    put(owner, slot, row, version) {
      const args = [row.ciphertext, row.expires, row.version, owner, slot];
      return (
        (version
          ? db
              .prepare(
                "UPDATE credentials SET ciphertext=?,expires=?,version=? WHERE owner=? AND slot=? AND version=?",
              )
              .run(...args, version)
          : db
              .prepare(
                "INSERT OR IGNORE INTO credentials(ciphertext,expires,version,owner,slot) VALUES(?,?,?,?,?)",
              )
              .run(...args)
        ).changes === 1
      );
    },
    drop: (owner, slot, version) =>
      db
        .prepare(
          "DELETE FROM credentials WHERE owner=? AND slot=? AND version=?",
        )
        .run(owner, slot, version).changes === 1,
    clear: (owner) =>
      db.prepare("DELETE FROM credentials WHERE owner=?").run(owner),
    close() {
      clearInterval(timer);
      db.close();
    },
  };
}
export function cookieIdentity(origin, key) {
  const secure = origin.startsWith("https:");
  const name = secure ? "__Host-drive-sync" : "drive_sync_local";
  const sign = (id) =>
    createHmac("sha256", key)
      .update(origin + "|" + id)
      .digest("base64url");
  return (request, headers, action) => {
    const raw =
      request.headers
        .get("cookie")
        ?.split(/;\s*/)
        .find((v) => v.startsWith(name + "="))
        ?.slice(name.length + 1) || "";
    const [id, mac] = raw.split(".");
    const ok =
      /^[\w-]{43}\.[\w-]{43}$/.test(raw) &&
      timingSafeEqual(Buffer.from(sign(id)), Buffer.from(mac));
    const end = ["disconnect", "revoke"].includes(action);
    if (!ok && action !== "start") return null;
    const seed = ok ? id : nonce();
    if (end || action === "start" || action === "exchange")
      headers.set(
        "set-cookie",
        name +
          "=" +
          (end ? "" : seed + "." + sign(seed)) +
          "; HttpOnly; SameSite=Lax; Path=/; Max-Age=" +
          (end ? 0 : 2592000) +
          (secure ? "; Secure" : ""),
      );
    return createHash("sha256").update(seed).digest("hex");
  };
}
export function brokerServer(options) {
  const handler = createBroker({
    ...options,
    identity: cookieIdentity(options.origin, options.key),
  });
  const callback = readFileSync(new URL("./callback.html", import.meta.url));
  return createServer(async (req, res) => {
    try {
      const path = req.url.split("?")[0];
      if (path === "/drive-auth/callback" && req.method === "GET") {
        res
          .writeHead(200, {
            "Content-Type": "text/html;charset=UTF-8",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
          })
          .end(callback);
        return;
      }
      if (path !== "/drive-auth") {
        res.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 8192) {
          res.writeHead(413).end();
          return;
        }
      }
      const r = await handler(
        new Request(options.origin + path, {
          method: req.method,
          headers: req.headers,
          body: req.method === "POST" ? body : undefined,
        }),
      );
      res
        .writeHead(r.status, Object.fromEntries(r.headers))
        .end(await r.text());
    } catch {
      res.writeHead(500).end();
    }
  });
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  process.umask(0o077);
  const {
    DRIVE_ORIGIN: origin,
    GOOGLE_CLIENT_ID: clientId,
    GOOGLE_CLIENT_SECRET: secret,
    DRIVE_KEY: key,
    DRIVE_SCOPES: allowed,
    PORT = 5188,
    DRIVE_DB,
  } = process.env;
  if (!secret)
    throw Error(
      "Set GOOGLE_CLIENT_SECRET in the broker environment before starting.",
    );
  const store = sqliteStore(
    DRIVE_DB ?? new URL("./drive.sqlite", import.meta.url),
  );
  const server = brokerServer({
    origin,
    clientId,
    secret,
    key,
    allowed,
    store,
  });
  server.listen(Number(PORT), "127.0.0.1", () =>
    console.log("Drive broker listening on loopback port " + PORT),
  );
}
