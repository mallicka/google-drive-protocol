import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { zipSync, strToU8 } from "fflate";
import {
  packSnapshot,
  unpackSnapshot,
  createIndexedDBOpfsAdapter,
  createLocalStorageAdapter,
  createJsonStorageAdapter,
} from "../dist/index.js";
test("deterministic ZIP with binary assets, unsafe paths and unsupported values", () => {
  const files = { "ñ/test.png": new Uint8Array([0, 255, 8]) };
  const bytes = packSnapshot({ data: { z: 0, a: 1 }, files });
  assert.deepEqual(bytes, packSnapshot({ files, data: { a: 1, z: 0 } }));
  assert.deepEqual(unpackSnapshot(bytes), { data: { a: 1, z: 0 }, files });
  for (const v of [Infinity, new Date(), undefined, new Map(), new Blob()])
    assert.throws(() => packSnapshot({ data: { v } }), /JSON/);
  for (const k of ["../leak", "/file", "a/../b", "a\\b", "a//b"]) {
    const zip = zipSync({
      "data.json": strToU8("{}"),
      ["files/" + k]: new Uint8Array(1),
    });
    assert.throws(() => unpackSnapshot(zip), /Unsafe/);
  }
});
test("prefix, raw, single-key and quota rollback", async () => {
  const map = new Map([
    ["a_raw", "hi"],
    ["a_data", "[1]"],
    ["other", "secret"],
  ]);
  const storage = {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i],
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => map.delete(k),
    setItem: (k, v) => {
      if (k === "a_fail") throw Error("quota");
      map.set(k, v);
    },
  };
  const a = createLocalStorageAdapter({ keyPrefix: "a_", storage });
  const old = await a.exportState();
  assert.deepEqual(old.data, { raw: "hi", data: [1] });
  await assert.rejects(a.importState({ data: { fail: 1 } }), /quota/);
  assert.deepEqual(await a.exportState(), old);
  const raw = createLocalStorageAdapter({
    keyPrefix: "a_",
    storage,
    raw: true,
  });
  assert.equal((await raw.exportState()).data.data, "[1]");
  await a.importState({ data: { item: false } });
  assert.equal(map.get("other"), "secret");
  assert.equal(map.has("a_raw"), false);
  const single = createJsonStorageAdapter({ key: "key", initial: [], storage });
  await single.importState({ data: "true" });
  assert.equal((await single.exportState()).data, "true");
});
test("IndexedDB preserves out-of-line keys and aborts an entire multi-store transaction", async () => {
  await new Promise((resolve) => {
    const req = indexedDB.open("db", 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore("notes", { keyPath: "id" }).add({ id: "a" });
      req.result.createObjectStore("tags").add({ text: "red" }, 55);
      req.result.createObjectStore("private").add(1, 1);
    };
    req.onsuccess = () => {
      req.result.close();
      resolve();
    };
  });
  const a = createIndexedDBOpfsAdapter({
    dbName: "db",
    storeNames: ["notes", "tags"],
  });
  const old = await a.exportState();
  assert.deepEqual(old.keys.tags, [55]);
  await a.importState({ data: { notes: [], tags: [] }, keys: { tags: [] } });
  await a.importState(unpackSnapshot(packSnapshot(old)));
  const bad = structuredClone(old);
  bad.data.notes.push({ id: "a" });
  await assert.rejects(a.importState(bad));
  assert.deepEqual(await a.exportState(), old);
  await assert.rejects(a.importState({ data: { tags: [] } }));
  assert.deepEqual(await a.exportState(), old);
  await assert.rejects(
    createIndexedDBOpfsAdapter({ dbName: "missing" }).exportState(),
    /Initialize/,
  );
});
