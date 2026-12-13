// Only ship the public landing files and npm's allowlisted package outputs.
import { readFileSync, copyFileSync, mkdirSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
const { version, driveSyncCDN } = JSON.parse(readFileSync("package.json"));
const js = readFileSync("site/page.js", "utf8");
const html = readFileSync("site/index.html", "utf8");
const release = driveSyncCDN.version;
assert.equal(
  version,
  release,
  "Update the download targets before publishing a different SDK version",
);
for (const [file, sri] of Object.entries(driveSyncCDN.integrity)) {
  const bytes = readFileSync("dist/" + file);
  assert.equal(
    "sha384-" + createHash("sha384").update(bytes).digest("base64"),
    sri,
    file + " differs from the published SDK",
  );
}
assert(js.includes(driveSyncCDN.integrity["drive-sync.min.js"]));
assert(js.includes("/v" + release + "/drive-sync.min.js"));
mkdirSync("public-site", { recursive: true });
for (const name of [
  "index.html",
  "style.css",
  "page.js",
  "cover.svg",
  "mark.svg",
  "drive-sync.mp4",
  "plex.woff2",
  "manrope.woff2",
  "Plex-LICENSE.txt",
  "Manrope-LICENSE.txt",
]) {
  copyFileSync("site/" + name, "public-site/" + name);
}
assert(statSync("public-site/drive-sync.mp4").size > 100000);
for (const name of [
  "drive-sync-protocol-" + version + ".tgz",
  "drive-sync-protocol-browser-" + version + ".zip",
  "drive-sync-protocol-skill-" + version + ".zip",
]) {
  assert(html.includes('href="' + name + '"'));
  copyFileSync(name, "public-site/" + name);
}
