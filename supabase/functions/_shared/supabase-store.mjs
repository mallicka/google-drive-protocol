// The Edge Function verifies the JWT with Auth and never accepts a user ID from a request body.
export function supabaseStorage(url, key, transport = fetch) {
  async function identity(req) {
    const bearer = req.headers.get("authorization");
    if (!bearer?.startsWith("Bearer ")) return;
    const res = await transport(url + "/auth/v1/user", {
      headers: { apikey: key, authorization: bearer },
    });
    if (!res.ok) return;
    const user = await res.json();
    if (user.role === "authenticated" && user.id) return user.id;
  }
  async function db(method, owner, slot, version, body) {
    const filter = new URLSearchParams();
    if (method !== "POST") {
      filter.set("owner_id", "eq." + owner);
      if (slot) filter.set("slot", "eq." + slot);
      if (version) filter.set("version", "eq." + version);
    }
    const r = await transport(url + "/rest/v1/drive_broker?" + filter, {
      method,
      headers: {
        apikey: key,
        authorization: "Bearer " + key,
        "content-type": "application/json",
        prefer: "return=representation",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (r.status === 409 && method === "POST") return [];
    if (!r.ok) throw Error("Drive credential storage unavailable.");
    return r.json();
  }
  const store = {
    async get(owner, slot) {
      const [row] = await db("GET", owner, slot);
      if (row) return { ...row, expires: Date.parse(row.expires_at) };
    },
    async put(owner, slot, row, version) {
      const data = {
        owner_id: owner,
        slot,
        ciphertext: row.ciphertext,
        version: row.version,
        expires_at: new Date(row.expires).toISOString(),
      };
      const result = await db(
        version ? "PATCH" : "POST",
        owner,
        slot,
        version,
        data,
      );
      return result.length === 1;
    },
    async drop(owner, slot, version) {
      return (await db("DELETE", owner, slot, version)).length === 1;
    },
    clear: (owner) => db("DELETE", owner),
  };
  return { store, identity };
}
