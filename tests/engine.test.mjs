import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { unzipSync } from "fflate";
import {
  BackupEncryptionError,
  generateRecoveryCode,
  recoveryKey,
  passphraseKey,
  passkeyKey,
  createDriveSync,
  createJsonAdapter,
  SyncConflictError,
  ConcurrentWriteError,
  DriveManifestSchema,
  AuthRequiredError,
  GoogleBrowserAuth,
  DriveRestClient,
  DRIVE_FILE_SCOPE,
  parseDriveFolderId,
  sha256Hex,
  unpackSnapshot,
} from "../dist/index.js";

// Exercise the real REST transport at its fetch boundary, including multipart binary bodies.
function setup(t) {
  const files = new Map();
  let count = 0;
  const drive = { files };
  const nextId = () => {
    while (files.has("id" + (count + 1))) count++;
    return "id" + ++count;
  };
  const json = Response.json.bind(Response);
  t.mock.method(
    globalThis,
    "fetch",
    async (input, { headers, method = "GET", body }) => {
      assert.equal(headers.get("authorization"), "Bearer test-token");
      const url = new URL(input);
      assert.equal(url.origin, "https://www.googleapis.com");
      const id = url.pathname.split("/").at(-1);
      const file = files.get(id);
      if (url.searchParams.has("q")) {
        const q = url.searchParams.get("q");
        const folder = q.includes("application/vnd.google-apps.folder");
        const media = q.includes("application/octet-stream");
        const parent = q.match(/'([a-z0-9]+)' in parents/i)?.[1];
        return json({
          files: [...files.values()]
            .filter(
              (f) =>
                !f.trashed &&
                (!q.includes("'me' in owners") || f.ownedByMe !== false) &&
                (!parent || f.parents?.includes(parent)) &&
                (folder
                  ? f.mimeType.endsWith("folder") &&
                    (q.includes("'blobs'")
                      ? f.name === "blobs"
                      : f.name !== "blobs")
                  : media
                    ? f.mimeType === "application/octet-stream"
                    : q.includes("application/zip")
                      ? f.mimeType === "application/zip"
                      : f.name === "manifest.json"),
            )
            .map(({ content, ...f }) => f),
        });
      }
      if (method === "POST" && !url.search) {
        const item = { ...JSON.parse(body), id: nextId() };
        files.set(item.id, item);
        return json(item);
      }
      if (url.searchParams.get("uploadType") === "multipart") {
        const boundary = headers.get("content-type").split("boundary=")[1];
        const bytes = Buffer.from(await body.arrayBuffer());
        const meta = JSON.parse(
          bytes
            .subarray(
              bytes.indexOf("\r\n\r\n") + 4,
              bytes.indexOf("\r\n--" + boundary),
            )
            .toString(),
        );
        const content = bytes.subarray(
          bytes.indexOf("\r\n\r\n", bytes.indexOf("\r\n--" + boundary)) + 4,
          bytes.lastIndexOf("\r\n--" + boundary),
        );
        if (meta.name === "manifest.json" && drive.fail)
          return json({}, { status: 500 });
        if (file) {
          assert.equal(method, "PATCH");
          assert.equal(headers.get("if-match"), '"' + file.version + '"');
          if (drive.race) return json({}, { status: 412 });
        }
        const item = {
          ...file,
          ...meta,
          capabilities: { canDownload: true, canModifyContent: true },
          content,
          id: file?.id ?? nextId(),
          version: String(Number(file?.version ?? 0) + 1),
          size: String(content.length),
          sha256Checksum: await sha256Hex(content),
        };
        files.set(item.id, item);
        if (meta.name === "manifest.json") drive.head = item;
        else drive.onArchive?.();
        return json({
          id: item.id,
          name: item.name,
          sha256Checksum: drive.corrupt ? "invalid" : item.sha256Checksum,
        });
      }
      assert.ok(file);
      if (method === "PATCH") {
        assert.deepEqual(JSON.parse(body), { trashed: true });
        file.trashed = true;
        return json({});
      }
      if (url.searchParams.get("alt") === "media") {
        if (file.mimeType === "application/octet-stream")
          drive.reads = (drive.reads ?? 0) + 1;
        if (file.mimeType === "application/zip") drive.onDownload?.();
        return new Response(file.content, {
          headers: { etag: '"' + file.version + '"' },
        });
      }
      return json(file);
    },
  );
  return drive;
}
function device(options = {}) {
  const state = { text: "first" };
  const adapter = createJsonAdapter({
    getState: () => ({ ...state }),
    setState: (data) => {
      state.text = data.text;
    },
  });
  const engine = createDriveSync({
    appName: "Notes",
    clientId: "test",
    adapter,
    schema: z.strictObject({ text: z.string() }),
    getAccessToken: async () => "test-token",
    ...options,
  });
  return { engine, state };
}
test("two devices, skip duplicate, clean pull, conflict, keep local and restore retained history", async (t) => {
  const d = setup(t);
  const a = device({ maxBackups: 2 }),
    b = device({ maxBackups: 2 });
  await a.engine.connect();
  const first = await a.engine.push();
  assert.equal((await a.engine.push()).rev, 1);
  assert.equal(d.files.size, 3);
  b.state.text = "other";
  await assert.rejects(b.engine.sync(), SyncConflictError);
  assert.equal(b.state.text, "other");
  await b.engine.pull();
  assert.equal(b.state.text, "first");
  a.state.text = "next";
  const second = await a.engine.push();
  await b.engine.sync();
  assert.equal(b.state.text, "next");
  a.state.text = "remote";
  b.state.text = "local";
  await a.engine.push();
  assert.equal(d.files.get(first.latestSnapshotId).trashed, true);
  await assert.rejects(b.engine.push(), SyncConflictError);
  assert.equal(b.state.text, "local");
  const latest = await b.engine.push(true);
  assert.equal(latest.rev, 4);
  assert.equal(d.files.get(second.latestSnapshotId).trashed, true);
  await a.engine.pull(latest.history[1].fileId);
  assert.equal(a.state.text, "remote");
  await assert.rejects(a.engine.sync(), SyncConflictError);
  await assert.rejects(a.engine.pull("arbitrary"), /not found/);
  assert.equal(
    (await a.engine.downloadSnapshot()).size,
    latest.history[0].sizeBytes,
  );
});
test("remote decision, download both, abort and explicit local decision", async (t) => {
  setup(t);
  await device().engine.push();
  let choice = "abort";
  const b = device({
    onConflict: async (c) => {
      const both = await c.downloadBoth();
      assert.ok(both.remote.size && both.local.size);
      return choice;
    },
  });
  b.state.text = "keep";
  assert.equal((await b.engine.sync()).rev, 1);
  assert.equal(b.state.text, "keep");
  choice = "use-remote";
  await b.engine.sync();
  assert.equal(b.state.text, "first");
  const c = device({ onConflict: () => "use-local" });
  c.state.text = "latest";
  assert.equal((await c.engine.sync()).rev, 2);
});
test("invalid checksum, schema, and manifest fail before import", async (t) => {
  const d = setup(t);
  const a = device();
  const head = await a.engine.push();
  const b = device({ schema: z.strictObject({ n: z.number() }) });
  await assert.rejects(b.engine.pull(), /invalid_type/);
  const zip = d.files.get(head.latestSnapshotId);
  zip.content[5] ^= 1;
  a.state.text = "local";
  await assert.rejects(a.engine.pull(), /checksum/);
  assert.equal(a.state.text, "local");
  assert.throws(() => DriveManifestSchema.parse({ ...head, rev: 8 }));
  d.head.content = Buffer.from(
    JSON.stringify({ ...head, appName: "Different" }),
  );
  await assert.rejects(a.engine.pull(), /another application/);
});
test("interrupted manifest write and concurrent edit never advance local base or evict", async (t) => {
  const d = setup(t),
    a = device({ maxBackups: 1 });
  const first = await a.engine.push();
  a.state.text = "new";
  d.fail = true;
  await assert.rejects(a.engine.push(), /500/);
  d.fail = false;
  d.race = true;
  await assert.rejects(a.engine.push(), ConcurrentWriteError);
  d.race = false;
  assert.equal(d.files.get(first.latestSnapshotId).trashed, undefined);
  d.onArchive = () => {
    const updated = JSON.parse(d.head.content);
    updated.history[0].fileName = "changed.zip";
    d.head.content = Buffer.from(JSON.stringify(updated));
  };
  await assert.rejects(a.engine.push(), ConcurrentWriteError);
  assert.equal((await a.engine.push()).rev, 2);
});
test("user edited during download or resolution", async (t) => {
  const d = setup(t);
  await device().engine.push();
  const b = device({
    onConflict: () => {
      b.state.text = "updated";
      return "use-remote";
    },
  });
  b.state.text = "before";
  await assert.rejects(b.engine.sync(), ConcurrentWriteError);
  d.onDownload = () => {
    b.state.text = "latest";
  };
  await assert.rejects(b.engine.pull(), ConcurrentWriteError);
  assert.equal(b.state.text, "latest");
});
test("cleanup refuses modified archives", async (t) => {
  const d = setup(t),
    errors = [];
  const a = device({ maxBackups: 1, onCleanupError: (e) => errors.push(e) });
  const first = await a.engine.push();
  const file = d.files.get(first.latestSnapshotId);
  file.parents = ["elsewhere"];
  a.state.text = "second";
  await assert.rejects(a.engine.push(), /Latest version unavailable/);
  await a.engine.repairLatest(d.head.parents[0], first.latestSnapshotId);
  assert.equal(errors.length, 1);
  assert.equal(file.trashed, undefined);
});
test("real GIS interface, expired token and popup cancellation", async (t) => {
  let response,
    requested = 0;
  globalThis.google = {
    accounts: {
      oauth2: {
        initTokenClient: (c) => {
          assert.equal(c.scope, DRIVE_FILE_SCOPE);
          assert.equal(c.client_id, "web-id");
          return {
            requestAccessToken() {
              requested++;
              response(c);
            },
          };
        },
      },
    },
  };
  t.after(() => delete globalThis.google);
  const auth = new GoogleBrowserAuth("web-id");
  response = (c) => c.callback({ access_token: "test", expires_in: 3600 });
  await auth.getToken();
  await auth.getToken(false);
  assert.equal(requested, 1);
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("", { status: 401 }),
  );
  const drive = new DriveRestClient(
    () => auth.getToken(false),
    () => auth.invalidate(),
  );
  await assert.rejects(drive.downloadBinary("file"), AuthRequiredError);
  await assert.rejects(auth.getToken(false), AuthRequiredError);
  response = (c) => c.error_callback({ type: "popup_closed" });
  await assert.rejects(auth.getToken(), /popup_closed/);
});
test("large ZIP uses a resumable session and sends bytes only to a Google API origin", async (t) => {
  const drive = new DriveRestClient(async () => "token");
  const params = {
    folderId: "folder",
    fileName: "data.zip",
    content: new Uint8Array(5000001),
    mimeType: "application/zip",
  };
  let location = "https://example.org/";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method === "POST") {
      assert.match(url, /uploadType=resumable/);
      return new Response("", { headers: { location } });
    }
    assert.equal(url, location);
    assert.equal(init.method, "PUT");
    assert.equal(init.body.size, 5000001);
    return Response.json({ id: "zip" });
  });
  await assert.rejects(drive.uploadFile(params), /Invalid Drive upload/);
  location = "https://www.googleapis.com/upload/drive/v3/files?upload_id=test";
  assert.equal((await drive.uploadFile(params)).id, "zip");
});
test("server digest mismatch leaves manifest untouched", async (t) => {
  const d = setup(t);
  d.corrupt = true;
  await assert.rejects(device().engine.push(), /checksum mismatch/);
  assert.equal(d.head, undefined);
});
test("duplicate manifests fail closed and outgoing schema errors prevent uploads", async (t) => {
  const d = setup(t);
  const a = device();
  a.state.text = 1;
  await assert.rejects(a.engine.push(), /invalid_type/);
  assert.equal(d.files.size, 1);
  a.state.text = "first";
  await a.engine.push();
  d.files.set("dup", { ...d.head, id: "dup" });
  await assert.rejects(a.engine.sync(), /Multiple matching/);
});

test("Drive metadata version changes alone do not invalidate a pull or cause a stale If-Match", async (t) => {
  const d = setup(t),
    a = device();
  await a.engine.push();
  d.onDownload = () => {
    d.head.version = "77";
  };
  a.state.text = "before";
  await a.engine.pull();
  assert.equal(a.state.text, "first");
  d.onArchive = () => {
    d.head.version = "78";
  };
  a.state.text = "next";
  assert.equal((await a.engine.push()).rev, 2);
});
test("a manifest content edit during pull still blocks import", async (t) => {
  const d = setup(t),
    a = device();
  await a.engine.push();
  d.onDownload = () => {
    const updated = JSON.parse(d.head.content);
    updated.history[0].fileName = "renamed.zip";
    d.head.content = Buffer.from(JSON.stringify(updated));
  };
  a.state.text = "leave untouched";
  await assert.rejects(a.engine.pull(), ConcurrentWriteError);
  assert.equal(a.state.text, "leave untouched");
});

const mediaFile = (n) => new Uint8Array([n, 0, 255]);
function mediaDevice(options = {}) {
  const state = {
    text: "one",
    files: { "a.wav": mediaFile(1), "folder/b.wav": mediaFile(1) },
  };
  const { engine } = device({
    ...options,
    adapter: {
      async exportState() {
        return { data: { text: state.text }, files: state.files };
      },
      async importState({ data, files }) {
        state.text = data.text;
        state.files = files;
      },
    },
  });
  return { engine, state };
}
const mediaFiles = (d) =>
  [...d.files.values()].filter(
    (f) => f.mimeType === "application/octet-stream",
  );
test("v2 uploads each unique blob once, reuses paths, skips identical backups and exports portable ZIPs", async (t) => {
  const d = setup(t),
    statuses = [],
    a = mediaDevice({ onStatusChange: (s) => statuses.push(s) });
  const first = await a.engine.push();
  assert.equal(first.protocolVersion, "2.0");
  assert.equal(mediaFiles(d).length, 1);
  assert.equal(first.blobs["a.wav"].fileId, first.blobs["folder/b.wav"].fileId);
  assert.equal(first.blobs["a.wav"].hash, await sha256Hex(mediaFile(1)));
  assert.ok(statuses.includes("hashing"));
  const original = d.files.get(first.latestSnapshotId);
  assert.equal(original.content.includes(Buffer.from("files/")), false);
  assert.equal((await a.engine.push()).rev, 1);
  a.state.text = "review";
  await a.engine.push();
  a.state.files = { "renamed.wav": mediaFile(1) };
  const renamed = await a.engine.push();
  assert.equal(renamed.rev, 3);
  assert.equal(mediaFiles(d).length, 1);
  a.state.files["renamed.wav"] = mediaFile(2);
  const changed = await a.engine.push();
  assert.notEqual(renamed.checksum, changed.checksum);
  assert.equal(mediaFiles(d).length, 2);
  const b = mediaDevice();
  b.state.files = {};
  await b.engine.pull(first.latestSnapshotId);
  assert.equal(d.reads, 1);
  assert.deepEqual(b.state.files["folder/b.wav"], mediaFile(1));
  await b.engine.pull(renamed.latestSnapshotId);
  assert.deepEqual(b.state.files, { "renamed.wav": mediaFile(1) });
  assert.equal(d.reads, 1);
  await b.engine.pull();
  assert.deepEqual(b.state.files, a.state.files);
  assert.equal(d.reads, 2);
  const blob = await b.engine.downloadSnapshot();
  assert.deepEqual(
    unpackSnapshot(new Uint8Array(await blob.arrayBuffer())).files,
    b.state.files,
  );
});
test("v2 restores verify hashes and media index before import", async (t) => {
  const d = setup(t),
    a = mediaDevice();
  const m = await a.engine.push();
  a.state.files = {};
  a.state.text = "untouched";
  const f = mediaFiles(d)[0];
  f.content[0] ^= 1;
  await assert.rejects(a.engine.pull(), /Media checksum/);
  assert.equal(a.state.text, "untouched");
  f.content[0] ^= 1;
  const bad = structuredClone(m);
  bad.blobs["a.wav"].hash = bad.history[0].blobs["a.wav"].hash = "f".repeat(64);
  d.head.content = Buffer.from(JSON.stringify(bad));
  await assert.rejects(a.engine.pull(), /index mismatch/);
  assert.equal(a.state.text, "untouched");
  assert.throws(() => DriveManifestSchema.parse({ ...m, blobs: {} }));
  assert.throws(() =>
    DriveManifestSchema.parse({ ...m, blobs: { "../bad": m.blobs["a.wav"] } }),
  );
});
test("v2 retains media while any snapshot references it and trashes only owned orphans", async (t) => {
  const d = setup(t),
    a = mediaDevice({ maxBackups: 2 });
  await a.engine.push();
  a.state.text = "two";
  await a.engine.push();
  a.state.files = { c: mediaFile(2) };
  await a.engine.push();
  const [first, second] = mediaFiles(d);
  assert.ok(!first.trashed);
  a.state.files = {};
  await a.engine.push();
  assert.equal(first.trashed, true);
  assert.ok(!second.trashed);
  second.appProperties = {};
  a.state.text = "final";
  await a.engine.push();
  assert.ok(!second.trashed);
});
test("v1 history survives upgrade and dedup opt-out keeps inline restores", async (t) => {
  setup(t);
  const old = mediaDevice({ deduplicateBlobs: false });
  const first = await old.engine.push();
  assert.equal(first.protocolVersion, "1.0");
  const a = mediaDevice();
  await a.engine.pull();
  assert.equal((await a.engine.sync()).rev, 1);
  a.state.files = { z: mediaFile(9) };
  assert.equal((await a.engine.push()).protocolVersion, "2.0");
  await a.engine.pull(first.latestSnapshotId);
  assert.deepEqual(a.state.files, old.state.files);
  await old.engine.pull();
  assert.deepEqual(old.state.files, { z: mediaFile(9) });
});
test("failed pushes reuse uploaded media and media conflicts download both complete copies", async (t) => {
  const d = setup(t),
    a = mediaDevice();
  d.fail = true;
  await assert.rejects(a.engine.push(), /500/);
  d.fail = false;
  await a.engine.push();
  assert.equal(mediaFiles(d).length, 1);
  const b = mediaDevice();
  b.state.files = { only: mediaFile(3) };
  let copies;
  await b.engine.sync(async (c) => {
    copies = await c.downloadBoth();
    return "abort";
  });
  for (const [key, app] of [
    ["local", b],
    ["remote", a],
  ]) {
    assert.deepEqual(
      unpackSnapshot(new Uint8Array(await copies[key].arrayBuffer())).files,
      app.state.files,
    );
  }
});

test("linked folders isolate personal discovery, respect viewers and require a choice after returning", async (t) => {
  const drive = setup(t);
  const owner = device();
  owner.state.text = "team";
  await owner.engine.push();
  const folder = drive.files.get(drive.head.parents[0]);
  folder.ownedByMe = false;
  folder.capabilities = { canAddChildren: false };
  const member = device();
  member.state.text = "personal";
  const mine = await member.engine.push();
  assert.notEqual(drive.head.parents[0], folder.id);
  const linked = await member.engine.selectFolder(
    "https://drive.google.com/drive/u/1/folders/" + folder.id + "?usp=sharing",
  );
  assert.equal(linked.canWrite, false);
  assert.equal(member.state.text, "personal");
  await member.engine.pull();
  assert.equal(member.state.text, "team");
  member.state.text = "updated";
  const total = drive.files.size;
  await assert.rejects(member.engine.push(true), /Read-only/);
  folder.capabilities.canAddChildren = true;
  drive.files.get(linked.manifestFileId).capabilities.canModifyContent = false;
  await assert.rejects(member.engine.sync(), /Read-only/);
  assert.equal(drive.files.size, total);
  drive.files.get(linked.manifestFileId).capabilities.canModifyContent = true;
  assert.equal((await member.engine.sync()).rev, 2);
  const personal = await member.engine.selectFolder();
  assert.equal(personal.manifest.latestSnapshotId, mine.latestSnapshotId);
  await assert.rejects(member.engine.sync(), SyncConflictError);
  await member.engine.pull();
  assert.equal(member.state.text, "personal");
});

test("folder links fail closed for wrong apps, missing manifests, bad URLs and inaccessible snapshots", async (t) => {
  const drive = setup(t);
  const { engine } = device();
  const first = await engine.push();
  const id = drive.head.parents[0];
  assert.equal(parseDriveFolderId(id), id);
  for (const bad of [
    "",
    "a/b",
    "https://example.org/drive/folders/abc",
    "https://drive.google.com/file/d/x/view",
  ])
    assert.throws(() => parseDriveFolderId(bad), /link or folder ID/);
  await assert.rejects(
    device({ appName: "Other" }).engine.selectFolder(id),
    /another application/,
  );
  drive.files.get(first.latestSnapshotId).capabilities.canDownload = false;
  assert.match(
    (await engine.selectFolder(id)).unavailable[first.latestSnapshotId],
    /cannot download/,
  );
  await engine.selectFolder();
  drive.head.trashed = true;
  await assert.rejects(engine.selectFolder(id), /accessible manifest/);
  assert.equal(engine.selectedFolderId, undefined);
  assert.equal(drive.files.size, 3);
});

test("scheduled sync skips identical data, pulls clean changes, pauses on conflict and checks the target", async (t) => {
  const drive = setup(t);
  let ready = true;
  const a = device({
    canAutoSync: () => ready,
    onConflict: () => assert.fail("timer must not resolve a conflict"),
  });
  const b = device();
  await a.engine.connect();
  const { folderId } = await a.engine.fetchManifest();
  await a.engine.syncScheduled(folderId);
  assert.equal((await a.engine.syncScheduled(folderId)).rev, 1);
  assert.equal(drive.files.size, 3);
  a.state.text = "outgoing";
  assert.equal((await a.engine.syncScheduled(folderId)).rev, 2);
  await b.engine.pull();
  b.state.text = "remote";
  await b.engine.push();
  await a.engine.syncScheduled(folderId);
  assert.equal(a.state.text, "remote");
  b.state.text = "other";
  await b.engine.push();
  a.state.text = "local";
  await assert.rejects(a.engine.syncScheduled(folderId), SyncConflictError);
  assert.equal(a.state.text, "local");
  await assert.rejects(a.engine.syncScheduled("wrong"), /folder changed/);
  ready = false;
  assert.throws(() => a.engine.syncScheduled(folderId), /unavailable/);
  ready = true;
  a.engine.disconnect();
  assert.throws(() => a.engine.syncScheduled(folderId), /unavailable/);
});

test("shared access retries 404 with separate user consent and verifies the account and write mode", async (t) => {
  const drive = setup(t);
  await device().engine.push();
  const id = drive.head.parents[0];
  drive.files.get(id).capabilities = { canAddChildren: true };
  const rest = globalThis.fetch;
  const scopes = [];
  let other = false;
  globalThis.google = {
    accounts: {
      oauth2: {
        initTokenClient: ({ scope, callback, include_granted_scopes }) => ({
          requestAccessToken() {
            assert.equal(include_granted_scopes, false);
            scopes.push(scope);
            callback({
              access_token: scope.split("/").pop(),
              scope,
              expires_in: 3600,
            });
          },
        }),
      },
    },
  };
  t.after(() => delete globalThis.google);
  t.mock.method(globalThis, "fetch", async (url, req) => {
    const token = req.headers.get("authorization");
    if (url.includes("/about?"))
      return Response.json({
        user: {
          permissionId: other ? "other" : "account",
          emailAddress: "member@example.com",
        },
      });
    if (token === "Bearer drive.file" && url.includes("/files/" + id + "?"))
      return Response.json({}, { status: 404 });
    if (url.includes("in+owners")) assert.equal(token, "Bearer drive.file");
    req.headers.set("authorization", "Bearer test-token");
    return rest(url, req);
  });
  const { engine, state } = device({
    getAccessToken: undefined,
    allowSharedDriveAccess: true,
  });
  await engine.connect();
  assert.equal(engine.accountEmail, "member@example.com");
  await assert.rejects(engine.selectFolder(id), /404/);
  assert.deepEqual(scopes, [DRIVE_FILE_SCOPE]);
  other = true;
  await assert.rejects(
    engine.authorizeFolder(id, "write"),
    /same Google account/,
  );
  assert.equal(engine.selectedFolderId, undefined);
  other = false;
  assert.equal((await engine.authorizeFolder(id, "read")).canWrite, false);
  await engine.pull();
  state.text = "new";
  await assert.rejects(engine.push(), /Read-only/);
  assert.equal((await engine.authorizeFolder(id, "write")).canWrite, true);
  assert.equal((await engine.push()).rev, 2);
  await engine.selectFolder();
  assert.equal(engine.sharedAccess, undefined);
  await assert.rejects(engine.selectFolder(id), /404/);
  assert.deepEqual(
    scopes.map((s) => s.split("/").pop()),
    ["drive.file", "drive", "drive.readonly", "drive"],
  );
});

test("deleting a folder or manifest never recreates an established library during sync", async (t) => {
  const drive = setup(t);
  let meta;
  const { engine, state } = device({
    adapter: {
      async exportState() {
        return { data: state };
      },
      async importState() {
        assert.fail("unexpected import");
      },
      async setMeta(_, v) {
        meta = v;
      },
      async getMeta() {
        return meta;
      },
    },
  });
  await engine.push();
  const folder = drive.files.get(drive.head.parents[0]);
  const total = drive.files.size;
  folder.trashed = true;
  await assert.rejects(engine.sync(), /backup folder was deleted/);
  await assert.rejects(
    device({
      adapter: { getMeta: async () => meta, setMeta: async () => {} },
    }).engine.fetchManifest(),
    /backup folder was deleted/,
  );
  await assert.rejects(
    device().engine.selectFolder(folder.id),
    /in Drive Trash/,
  );
  folder.trashed = false;
  drive.head.trashed = true;
  await assert.rejects(engine.push(), /manifest was deleted/);
  await assert.rejects(device().engine.fetchManifest(), /manifest was deleted/);
  assert.equal(drive.files.size, total);
  drive.head.trashed = false;
  assert.equal((await engine.sync()).rev, 1);
});
test("history keeps accessible backups when the head or an older snapshot disappears", async (t) => {
  const drive = setup(t);
  const a = device(),
    b = device();
  const older = await a.engine.push();
  a.state.text = "latest";
  const latest = await a.engine.push();
  const folder = drive.files.get(drive.head.parents[0]);
  folder.capabilities = { canAddChildren: true };
  const zip = drive.files.get(latest.latestSnapshotId);
  zip.trashed = true;
  const { unavailable } = await b.engine.selectFolder(folder.id);
  assert.match(unavailable[zip.id], /deleted/);
  assert.equal(unavailable[older.latestSnapshotId], undefined);
  b.state.text = "unsaved";
  await assert.rejects(b.engine.pull(), /Version 2 is unavailable/);
  assert.equal(b.state.text, "unsaved");
  await b.engine.pull(older.latestSnapshotId);
  assert.equal(b.state.text, "first");
  await assert.rejects(a.engine.sync(), /Latest version unavailable/);
  zip.trashed = false;
  await assert.rejects(
    a.engine.repairLatest(folder.id, zip.id),
    ConcurrentWriteError,
  );
  drive.files.delete(zip.id);
  const repaired = await a.engine.repairLatest(folder.id, zip.id);
  assert.equal(repaired.rev, 3);
  assert.equal((await a.engine.sync()).rev, 3);
  assert.match((await b.engine.fetchManifest()).unavailable[zip.id], /deleted/);
  await b.engine.pull();
  assert.equal(b.state.text, "latest");
});
test("missing media affects only the revisions that reference it", async (t) => {
  const drive = setup(t),
    a = mediaDevice();
  const first = await a.engine.push();
  a.state.files = {};
  const next = await a.engine.push();
  for (const f of mediaFiles(drive)) f.trashed = true;
  const { unavailable } = await a.engine.fetchManifest();
  assert.match(unavailable[first.latestSnapshotId], /Media deleted/);
  assert.equal(unavailable[next.latestSnapshotId], undefined);
  await assert.rejects(a.engine.pull(first.latestSnapshotId), /Media deleted/);
  await a.engine.pull();
});
test("write permission revoked between inspection and upload is surfaced without hiding quota errors", async (t) => {
  const rest = new DriveRestClient(async () => "test");
  let reason = "insufficientFilePermissions";
  t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { error: { message: reason, errors: [{ reason }] } },
      { status: 403 },
    ),
  );
  const write = () =>
    rest.uploadFile({
      folderId: "x",
      fileName: "test",
      mimeType: "application/zip",
      content: "x",
    });
  await assert.rejects(write(), /sharer has not granted you write access/);
  reason = "storageQuotaExceeded";
  await assert.rejects(write(), /storageQuotaExceeded/);
});
test("personal recovery rechecks deletion and never replaces a linked destination", async (t) => {
  const d = setup(t);
  const a = device(),
    b = device();
  await a.engine.push();
  const old = d.files.get(d.head.parents[0]);
  await b.engine.selectFolder(old.id);
  old.trashed = true;
  await assert.rejects(
    b.engine.replaceMissingPersonalFolder(),
    /shared folder/,
  );
  await assert.rejects(a.engine.fetchManifest(), /backup folder was deleted/);
  old.trashed = false;
  await assert.rejects(
    a.engine.replaceMissingPersonalFolder(),
    ConcurrentWriteError,
  );
  old.trashed = true;
  const fresh = await a.engine.replaceMissingPersonalFolder();
  assert.equal(fresh.rev, 1);
  assert.notEqual(old.id, d.head.parents[0]);
  assert.equal(old.trashed, true);
  assert.equal((await a.engine.sync()).rev, 1);
});

const aes = () =>
  crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
test("encrypted Drive history keeps records, attachment names, raw hashes and media private", async (t) => {
  const d = setup(t);
  const secret = "a confidential record";
  const media = Buffer.from("sample confidential media");
  const filename = "hidden/test.bin";
  const key = await passphraseKey("a disposable test passphrase");
  let payload = { data: { text: secret }, files: { [filename]: media } };
  const adapter = {
    async exportState() {
      return payload;
    },
    async importState(v) {
      payload = v;
    },
  };
  const a = device({ adapter, encryptionKey: key, maxBackups: 2 }).engine;
  const first = await a.push();
  assert.equal((await a.sync()).rev, 1);
  const original = first.history[0];
  const blob = original.blobs[filename];
  const stored = d.files.get(blob.fileId);
  assert.notEqual(stored.name, blob.hash);
  assert.equal(stored.name, await sha256Hex(stored.content));
  const envelope = JSON.parse(d.head.content);

  assert.equal(envelope.protocolVersion, "4.0");
  // Independent wire reader, with no SDK or Web Crypto decryption calls.
  const slot = envelope.slots[0];
  const derived = pbkdf2Sync(
    "a disposable test passphrase",
    Buffer.from(slot.salt, "base64"),
    600000,
    32,
    "sha256",
  );
  const common = [
    "Drive Sync Protocol / encrypted backups / v4",
    "Notes",
    d.head.parents[0],
    envelope.salt,
  ];
  const decrypt = (key, aad, sealed) => {
    const aes = createDecipheriv("aes-256-gcm", key, sealed.subarray(0, 12));
    aes.setAuthTag(sealed.subarray(-16));
    aes.setAAD(Buffer.from(JSON.stringify(aad)));
    return Buffer.concat([aes.update(sealed.subarray(12, -16)), aes.final()]);
  };
  const master = decrypt(
    derived,
    [...common, "wrap", slot.method, slot.salt],
    Buffer.from(slot.wrapped, "base64"),
  );
  const open = (kind, sealed) =>
    decrypt(
      master,
      kind === "manifest"
        ? [...common, kind, envelope.slots]
        : [...common, kind],
      sealed,
    );
  const inner = JSON.parse(
    open("manifest", Buffer.from(envelope.sealed, "base64")),
  );
  const outerZip = unzipSync(d.files.get(inner.latestSnapshotId).content);
  assert.deepEqual(Object.keys(outerZip), ["sealed.bin"]);
  const archive = unzipSync(open("snapshot:1", outerZip["sealed.bin"]));
  assert.equal(JSON.parse(Buffer.from(archive["data.json"])).text, secret);
  const pointer = inner.blobs[filename];
  assert.deepEqual(
    open("media:" + pointer.hash, d.files.get(pointer.fileId).content),
    media,
  );
  for (const f of d.files.values()) {
    for (const text of [
      secret,
      filename,
      media.toString(),
      original.checksum,
      blob.hash,
      "test passphrase",
    ]) {
      assert.ok(!f.content?.includes(text));
      assert.ok(!JSON.stringify(f.appProperties ?? {}).includes(text));
    }
  }
  const originalBytes = Buffer.from(stored.content);
  const snapshotBytes = Buffer.from(d.files.get(original.fileId).content);
  const code = await generateRecoveryCode();
  await a.setUnlockMethod(
    (await a.fetchManifest()).keySettings,
    await recoveryKey(code),
  );
  assert.deepEqual(stored.content, originalBytes);
  assert.deepEqual(d.files.get(original.fileId).content, snapshotBytes);
  const recovered = device({
    adapter,
    encryptionKey: await recoveryKey(code),
  }).engine;
  await recovered.pull();
  assert.deepEqual(Buffer.from(payload.files[filename]), media);
  payload.data.text = "second";
  const second = await a.push();
  assert.equal(second.blobs[filename].fileId, blob.fileId);
  const b = device({
    adapter,
    encryptionKey: await passphraseKey("a disposable test passphrase"),
  }).engine;
  payload = { data: { text: "empty" }, files: {} };
  await b.pull(original.fileId);
  assert.equal(payload.data.text, secret);
  assert.deepEqual(Buffer.from(payload.files[filename]), media);
  const plain = unpackSnapshot(
    new Uint8Array(await (await b.downloadSnapshot()).arrayBuffer()),
  );
  assert.equal(plain.data.text, "second");
  assert.equal(Buffer.from(plain.files[filename]).toString(), media.toString());
  payload = { data: { text: "third" }, files: {} };
  await a.push();
  assert.equal(d.files.get(original.fileId).trashed, true);
  assert.ok(!stored.trashed);
  payload.data.text = "fourth";
  await a.push();
  assert.equal(stored.trashed, true);
});
test("wrong key and wrong mode block reads, force-overwrite and plaintext downgrade", async (t) => {
  const d = setup(t);
  const a = device({
    encryptionKey: await passphraseKey("a secure test phrase"),
  });
  await a.engine.push();
  const before = Buffer.from(d.head.content);
  const bad = device({
    encryptionKey: await passphraseKey("different secure test phrase"),
  });
  bad.state.text = "preserve";
  await assert.rejects(bad.engine.pull(), BackupEncryptionError);
  await assert.rejects(bad.engine.push(true), BackupEncryptionError);
  await assert.rejects(
    device({ folderId: d.head.parents[0] }).engine.push(true),
    BackupEncryptionError,
  );
  assert.equal(bad.state.text, "preserve");
  assert.equal(d.files.size, 3);
  assert.deepEqual(d.head.content, before);
  const body = JSON.parse(before);
  body.sealed = body.sealed.replace(/^./, (c) => (c === "A" ? "B" : "A"));
  d.head.content = Buffer.from(JSON.stringify(body));
  await assert.rejects(a.engine.fetchManifest(), BackupEncryptionError);
});
test("encrypted mode rejects a plaintext library, missing keys and weak inputs", async (t) => {
  const d = setup(t);
  await device().engine.push();
  await assert.rejects(
    device({
      encryptionKey: await aes(),
      folderId: d.head.parents[0],
    }).engine.push(true),
    BackupEncryptionError,
  );
  assert.throws(
    () => device({ encryptionKey: undefined }),
    BackupEncryptionError,
  );
  await assert.rejects(passphraseKey("short"), BackupEncryptionError);
  const locked = device({ encryption: "required" }).engine;
  await assert.rejects(locked.push(), BackupEncryptionError);
  await assert.rejects(locked.fetchManifest(), BackupEncryptionError);
  assert.equal(d.files.size, 3);
});
test("AES-GCM protects historical restores, local changes, automatic sync and lock", async (t) => {
  const d = setup(t);
  const key = await aes();
  const a = device({ encryptionKey: key }),
    b = device({ encryption: "required" });
  b.engine.unlock(key);
  await b.engine.connect();
  const m = await a.engine.push();
  await b.engine.pull();
  a.state.text = "new";
  await a.engine.push();
  assert.equal((await b.engine.syncScheduled(d.head.parents[0])).rev, 2);
  assert.equal(b.state.text, "new");
  const zip = d.files.get(m.latestSnapshotId);
  zip.content[23] ^= 1;
  await assert.rejects(
    b.engine.pull(m.latestSnapshotId),
    BackupEncryptionError,
  );
  assert.equal(b.state.text, "new");
  b.engine.lock();
  assert.equal(b.engine.canAutoSync, false);
  await assert.rejects(b.engine.downloadSnapshot(), BackupEncryptionError);
  b.engine.unlock(await aes());
  await assert.rejects(b.engine.push(), BackupEncryptionError);
});
test("encrypted media substitution stops restore before import", async (t) => {
  const d = setup(t),
    key = await aes();
  const { engine } = device({
    encryptionKey: key,
    adapter: {
      async exportState() {
        return {
          data: { text: "protected" },
          files: { a: new Uint8Array([6, 7]) },
        };
      },
      async importState() {
        assert.fail();
      },
    },
  });
  const m = await engine.push();
  d.files.get(m.blobs.a.fileId).content[0] ^= 1;
  const b = device({ encryptionKey: key });
  await assert.rejects(b.engine.pull(), /media checksum/);
  assert.equal(b.state.text, "first");
});
test("WebAuthn PRF unlocks across calls, requires UV and rejects unsupported results", async (t) => {
  setup(t);
  const properties = ["isSecureContext", "PublicKeyCredential", "navigator"];
  for (const prop of properties) {
    const original = Object.getOwnPropertyDescriptor(globalThis, prop);
    t.after(() =>
      original
        ? Object.defineProperty(globalThis, prop, original)
        : Reflect.deleteProperty(globalThis, prop),
    );
  }
  let flags = 5,
    prf = true;
  const credentials = {
    async create({ publicKey }) {
      assert.equal(
        publicKey.authenticatorSelection.userVerification,
        "required",
      );
      return {
        rawId: new ArrayBuffer(16),
        getClientExtensionResults: () => ({ prf: { enabled: true } }),
      };
    },
    async get({ publicKey }) {
      assert.equal(publicKey.userVerification, "required");
      assert.ok(publicKey.extensions.prf.eval.first);
      const data = new Uint8Array(37);
      data[32] = flags;
      return {
        response: { authenticatorData: data.buffer },
        getClientExtensionResults: () =>
          prf
            ? { prf: { results: { first: new Uint8Array(32).fill(8).buffer } } }
            : {},
      };
    },
  };
  for (const [prop, value] of Object.entries({
    isSecureContext: true,
    PublicKeyCredential: class {},
    navigator: { credentials },
  }))
    Object.defineProperty(globalThis, prop, { value, configurable: true });
  const a = device({ encryptionKey: await passkeyKey({ create: true }) });
  a.state.text = "passkey";
  await a.engine.push();
  let settings = (await a.engine.fetchManifest()).keySettings;
  const phrase = await passphraseKey("alternate test phrase");
  settings = await a.engine.setUnlockMethod(settings, phrase);
  const alt = device({ encryptionKey: phrase });
  await alt.engine.pull();
  assert.equal(alt.state.text, "passkey");
  const b = device({ encryptionKey: await passkeyKey() });
  await b.engine.pull();
  assert.equal(b.state.text, "passkey");
  await b.engine.removeUnlockMethod(settings, "passphrase");
  await assert.rejects(alt.engine.fetchManifest(), BackupEncryptionError);
  flags = 1;
  await assert.rejects(passkeyKey(), BackupEncryptionError);
  flags = 5;
  prf = false;
  await assert.rejects(passkeyKey(), BackupEncryptionError);
});
test("encrypted snapshots randomize repeat writes and authenticate their folder", async (t) => {
  const drive = setup(t);
  const encryptionKey = await aes();
  const a = device({ encryptionKey });
  const first = await a.engine.push();
  const second = await a.engine.push(true);
  assert.equal(first.checksum, second.checksum);
  assert.notEqual(first.history[0].cipherHash, second.history[0].cipherHash);
  const folder = drive.head.parents[0];
  drive.files.set("foreign", { ...drive.files.get(folder), id: "foreign" });
  drive.files.set("copied", {
    ...drive.head,
    id: "copied",
    parents: ["foreign"],
  });
  const copy = device({ encryptionKey, folderId: "foreign" });
  await assert.rejects(copy.engine.fetchManifest(), BackupEncryptionError);
  const original = device({ encryptionKey, folderId: folder });
  await original.engine.pull(first.latestSnapshotId);
  assert.equal(original.state.text, a.state.text);
});

test("offline recovery resets a forgotten passphrase without rewriting history", async (t) => {
  const d = setup(t);
  const old = await passphraseKey("original test passphrase");
  const a = device({ encryptionKey: old });
  const first = await a.engine.push();
  a.state.text = "second";
  const second = await a.engine.push();
  const snapshots = second.history.map((h) => d.files.get(h.fileId));
  const code = await generateRecoveryCode();
  const normalized = code.toLowerCase().replaceAll("-", " ");
  const corrupt = code.slice(0, -1) + (code.endsWith("0") ? "1" : "0");
  await assert.rejects(recoveryKey(corrupt), /Invalid recovery/);
  let settings = (await a.engine.fetchManifest()).keySettings;
  settings = await a.engine.setUnlockMethod(settings, await recoveryKey(code));
  assert.deepEqual(settings.methods, ["passphrase", "recovery"]);
  assert.equal(settings.current, "passphrase");
  assert.ok(!d.head.content.includes(code));
  const rescue = device({ encryptionKey: await recoveryKey(normalized) });
  await rescue.engine.pull(first.latestSnapshotId);
  assert.equal(rescue.state.text, "first");
  await assert.rejects(
    rescue.engine.removeUnlockMethod(settings, "passphrase"),
    /primary/,
  );
  await assert.rejects(
    rescue.engine.removeUnlockMethod(settings, "recovery"),
    /primary/,
  );
  const updated = await passphraseKey("my new test passphrase");
  settings = await rescue.engine.setUnlockMethod(settings, updated);
  await assert.rejects(a.engine.fetchManifest(), BackupEncryptionError);
  const b = device({ encryptionKey: updated });
  await b.engine.pull();
  assert.equal(b.state.text, "second");
  const newCode = await generateRecoveryCode();
  settings = await b.engine.setUnlockMethod(
    settings,
    await recoveryKey(newCode),
  );
  await assert.rejects(rescue.engine.fetchManifest(), BackupEncryptionError);
  const rescue2 = device({ encryptionKey: await recoveryKey(newCode) });
  await rescue2.engine.pull();
  settings = await b.engine.removeUnlockMethod(settings, "recovery");
  await assert.rejects(rescue2.engine.fetchManifest(), BackupEncryptionError);
  assert.deepEqual(settings.methods, ["passphrase"]);
  const final = await passphraseKey("rotate active test phrase");
  settings = await b.engine.setUnlockMethod(settings, final);
  assert.equal((await b.engine.sync()).rev, 2);
  await assert.rejects(
    device({ encryptionKey: updated }).engine.fetchManifest(),
    BackupEncryptionError,
  );
  for (const record of snapshots) assert.equal(d.files.get(record.id), record);
  const c = device({ encryptionKey: final });
  await c.engine.pull(first.latestSnapshotId);
  assert.equal(c.state.text, "first");
});
test("key edits reject stale state, competing writes, editors and viewers", async (t) => {
  const d = setup(t);
  const encryptionKey = await passphraseKey("owner test credential");
  const { engine } = device({ encryptionKey });
  await engine.push();
  const settings = (await engine.fetchManifest()).keySettings;
  const recovery = await recoveryKey(await generateRecoveryCode());
  d.race = true;
  await assert.rejects(
    engine.setUnlockMethod(settings, recovery),
    ConcurrentWriteError,
  );
  d.race = false;
  const latest = await engine.setUnlockMethod(settings, recovery);
  const saved = d.head;
  await assert.rejects(
    engine.setUnlockMethod(settings, recovery),
    ConcurrentWriteError,
  );
  const folder = d.files.get(settings.folderId);
  folder.ownedByMe = false;
  for (const canAddChildren of [true, false]) {
    folder.capabilities = { canAddChildren };
    const other = device({ encryptionKey, folderId: settings.folderId }).engine;
    assert.equal((await other.fetchManifest()).keySettings.canManage, false);
    await assert.rejects(other.removeUnlockMethod(latest, "recovery"), /owner/);
  }
  assert.equal(saved, d.head);
  const body = JSON.parse(saved.content);
  body.slots.pop();
  saved.content = Buffer.from(JSON.stringify(body));
  await assert.rejects(
    device({
      encryptionKey,
      folderId: settings.folderId,
    }).engine.fetchManifest(),
    BackupEncryptionError,
  );
});
test("recovery cannot create a new library", async (t) => {
  const d = setup(t);
  const { engine } = device({
    encryptionKey: await recoveryKey(await generateRecoveryCode()),
  });
  await assert.rejects(engine.push(), /existing backup/);
  assert.equal(d.files.size, 0);
  assert.ok(!d.head);
});
test("0.7.0 encrypted fixture opens without silent conversion", async (t) => {
  const d = setup(t);
  const { readFileSync } = await import("node:fs");
  for (const record of JSON.parse(
    readFileSync(new URL("fixtures/encrypted-v3.json", import.meta.url)),
  )) {
    if (record.content) record.content = Buffer.from(record.content, "base64");
    d.files.set(record.id, record);
    if (record.name === "manifest.json") d.head = record;
  }
  const a = device({
    encryptionKey: await passphraseKey("legacy disposable test key"),
  });
  a.state.text = "";
  await a.engine.pull();
  assert.equal(a.state.text, "first");
  const settings = (await a.engine.fetchManifest()).keySettings;
  assert.equal(settings.legacy, true);
  assert.equal(settings.canManage, false);
  await assert.rejects(
    a.engine.setUnlockMethod(
      settings,
      await recoveryKey(await generateRecoveryCode()),
    ),
    /legacy/,
  );
  assert.equal((await a.engine.push()).rev, 1);
  a.state.text = "new legacy revision";
  assert.equal((await a.engine.push()).rev, 2);
  assert.equal(JSON.parse(d.head.content).protocolVersion, "3.0");
  const b = device({
    encryptionKey: await passphraseKey("legacy disposable test key"),
  });
  await b.engine.pull();
  assert.equal(b.state.text, a.state.text);
});
