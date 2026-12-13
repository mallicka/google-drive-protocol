import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { build } from "esbuild";

const docs = [
  "SKILL.md",
  "ENCRYPTION.md",
  "DEPLOYMENT.md",
  "README.md",
  "README2.md",
  "PROTOCOL.md",
  "OAUTH-BACKEND.md",
];
const read = (path) => readFileSync(path, "utf8");
const check = (...args) =>
  spawnSync(process.execPath, ["scripts/drive-check.mjs", ...args], {
    encoding: "utf8",
  });
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "drive-docs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("portable references resolve and all example CDN tags match the published SDK", (t) => {
  const dir = scratch(t);
  const pkg = JSON.parse(read("package.json"));
  const included = ["README.md", "LICENSE", ...pkg.files];
  for (const path of docs) {
    const doc = read(path);
    for (const [, target] of doc.matchAll(/\]\(([^)]+)\)/g)) {
      if (/^https?:/.test(target)) continue;
      const [file, anchor] = target.split("#");
      if (file) {
        assert.ok(existsSync(file), path + " → " + file);
        assert.ok(
          included.some(
            (p) =>
              file === p ||
              file.startsWith(p + "/") ||
              p.startsWith(file + "/"),
          ),
          file + " excluded from package",
        );
      }
      if (anchor) {
        const headings = [...read(file || path).matchAll(/^#+ (.*)$/gm)].map(
          ([, h]) =>
            h
              .toLowerCase()
              .replace(/[^a-z0-9 -]/g, "")
              .replaceAll(" ", "-"),
        );
        assert.ok(headings.includes(anchor), path + " → " + target);
      }
    }
    // Snippets are independent pages. Never combine a self-hosted encryption
    // example with the published plaintext SDK in a different snippet.
    for (const [i, match] of [
      ...doc.matchAll(/```html\s+([\s\S]*?)```/g),
    ].entries())
      writeFileSync(join(dir, path + i + ".html"), match[1]);
  }
  writeFileSync(join(dir, "sample.html"), read("examples/index.html"));
  const result = check(
    "--origin",
    "https://notes.example.com",
    "--public-dir",
    dir,
  );
  assert.equal(result.status, 0, result.stderr);
  writeFileSync(
    join(dir, "sample.html"),
    read("examples/index.html") +
      "<drive-sync-encrypted></drive-sync-encrypted>",
  );
  assert.equal(
    check("--origin", "https://notes.example.com", "--public-dir", dir).status,
    1,
  );
  writeFileSync(
    join(dir, "sample.html"),
    read("examples/index.html").replace("sha384-", "bad-"),
  );
  assert.equal(
    check("--origin", "https://notes.example.com", "--public-dir", dir).status,
    1,
  );
});

test("deployment helper distinguishes auth modes and flags unsafe public assets without printing secrets", (t) => {
  const origin = "http://localhost:5176";
  const run = (...args) => check("--origin", origin, ...args);
  assert.equal(check("--origin", "https://app.example.com/page").status, 1);
  assert.equal(check("--origin", "http://app.example.com").status, 1);
  assert.equal(
    run("--mode", "browser").stdout.includes("/drive-auth/callback"),
    false,
  );
  assert.ok(
    run("--mode", "broker").stdout.includes(origin + "/drive-auth/callback"),
  );
  assert.equal(
    run("--mode", "broker", "--callback-path", "/different").status,
    1,
  );
  assert.ok(
    run(
      "--mode",
      "supabase",
      "--callback-path",
      "/callback.html",
    ).stdout.includes("DRIVE_REDIRECT_URI=" + origin + "/callback.html"),
  );
  assert.equal(
    run("--mode", "supabase", "--callback-path", "//elsewhere.example").status,
    1,
  );
  const dir = scratch(t);
  const secret = "sb_secret_" + "synthetic".repeat(3);
  writeFileSync(join(dir, "app.js"), "const leak=" + JSON.stringify(secret));
  const result = run("--public-dir", dir);
  assert.equal(result.status, 1);
  assert.ok(result.stderr.includes("app.js"));
  assert.ok(!(result.stdout + result.stderr).includes(secret));
  const code = "DSR1" + "-ABCDEF12".repeat(9);
  writeFileSync(join(dir, "app.js"), JSON.stringify(code));
  const leak = run("--public-dir", dir);
  assert.equal(leak.status, 1);
  assert.match(leak.stderr, /recovery code/);
  assert.ok(!(leak.stdout + leak.stderr).includes(code));
});

test("media example rejects inconsistent imports before touching app storage", async () => {
  const { outputFiles } = await build({
    entryPoints: ["examples/indexeddb.ts"],
    write: false,
    bundle: true,
    format: "esm",
    platform: "browser",
  });
  const { checkedNotes } = await import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
  const note = { id: "n", text: "saved", audio: "clips/a.wav" };
  const snapshot = {
    data: { notes: [note] },
    files: { "clips/a.wav": new Uint8Array([8, 3]) },
  };
  const imported = [];
  const adapter = checkedNotes({
    async exportState() {
      return snapshot;
    },
    async importState(value) {
      imported.push(value);
    },
  });
  await adapter.importState(await adapter.exportState());
  await assert.rejects(() => adapter.importState({ ...snapshot, files: {} }));
  await assert.rejects(() =>
    adapter.importState({ ...snapshot, data: { notes: [] } }),
  );
  await assert.rejects(() =>
    adapter.importState({ ...snapshot, data: { notes: [note, note] } }),
  );
  assert.deepEqual(imported, [snapshot]);
});
