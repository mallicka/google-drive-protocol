import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { zipSync } from "fflate";

// Use npm's package allowlist, not a recursive copy of a developer's checkout.
const [pack] = JSON.parse(
  execFileSync("npm", ["pack", "--ignore-scripts", "--json"], {
    encoding: "utf8",
  }),
);
const names = new Set(pack.files.map((file) => file.path));
const required = [
  "SKILL.md",
  "ENCRYPTION.md",
  "examples/encrypted.html",
  "README.md",
  "README2.md",
  "DEPLOYMENT.md",
  "OAUTH-BACKEND.md",
  "PROTOCOL.md",
  "scripts/drive-check.mjs",
  "agents/openai.yaml",
  "examples/indexeddb.ts",
  "examples/index.html",
  "examples/react.tsx",
  "broker/.env.example",
  "broker/server.mjs",
  "broker/callback.html",
  "supabase/functions/drive-broker/index.ts",
  "supabase/functions/_shared/broker.mjs",
  "supabase/functions/_shared/supabase-store.mjs",
  "dist/drive-sync.min.js",
  "dist/drive-sync-supabase.min.js",
  "package.json",
  "LICENSE",
  "THIRD_PARTY_LICENSES.txt",
];
for (const path of required)
  if (!names.has(path)) throw Error("Incomplete skill. Missing " + path);
if (
  ![...names].some((path) =>
    /^supabase\/migrations\/\d+_drive_broker.sql$/.test(path),
  )
)
  throw Error("No migration");
const files = {};
for (const path of names) {
  if (
    path !== "broker/.env.example" &&
    /(?:^|\/)\.|\.sqlite|\.pem$|\.key$|\.tgz$|\.zip$/i.test(path)
  )
    throw Error("Unexpected private or nested file: " + path);
  files[pack.name + "/" + path] = readFileSync(path);
}
files[pack.name + "/" + pack.filename] = readFileSync(pack.filename);
const output = pack.name + "-skill-" + pack.version + ".zip";
writeFileSync(
  output,
  zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) }),
);
console.log(
  output,
  "includes",
  pack.filename,
  "and",
  names.size,
  "package files.",
);

// Keep the standalone preview separate from the deployable site and npm inputs.
const browser = {};
for (const path of [
  "dist/drive-sync.min.js",
  "dist/drive-sync-supabase.min.js",
  "examples/encrypted.html",
  "ENCRYPTION.md",
  "PROTOCOL.md",
  "LICENSE",
  "THIRD_PARTY_LICENSES.txt",
])
  browser[path] = files[pack.name + "/" + path];
const browserZip = pack.name + "-browser-" + pack.version + ".zip";
writeFileSync(
  browserZip,
  zipSync(browser, { level: 6, mtime: new Date(2000, 0, 1) }),
);
console.log(browserZip);
