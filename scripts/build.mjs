import { build } from "esbuild";
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const options = {
  target: "es2022",
  platform: "browser",
  bundle: true,
  minify: true,
  legalComments: "none",
};
const worker = await build({
  ...options,
  entryPoints: ["src/worker.ts"],
  write: false,
});
const sdk = {
  ...options,
  entryPoints: ["src/index.ts"],
  define: { WORKER_SOURCE: JSON.stringify(worker.outputFiles[0].text) },
  banner: {
    js:
      "/*! drive-sync-protocol v" +
      version +
      " | MIT | Includes fflate and Zod. See THIRD_PARTY_LICENSES.txt */",
  },
};
await build({ ...sdk, format: "esm", outfile: "dist/index.js" });
await build({
  ...sdk,
  format: "iife",
  globalName: "DriveSync",
  outfile: "dist/drive-sync.min.js",
});
const licenses = ["fflate", "zod"]
  .map((n) => n + "\n" + readFileSync("node_modules/" + n + "/LICENSE", "utf8"))
  .join("\n\n");
writeFileSync("THIRD_PARTY_LICENSES.txt", licenses);
const dir = "cdn/public/v" + version;
mkdirSync(dir, { recursive: true });
for (const file of ["LICENSE", "THIRD_PARTY_LICENSES.txt"])
  copyFileSync(file, dir + "/" + file);
copyFileSync("dist/drive-sync.min.js", dir + "/drive-sync.min.js");
writeFileSync("cdn/.vercelignore", ".env*\n.gitignore\n");
writeFileSync(
  "cdn/vercel.json",
  JSON.stringify(
    {
      outputDirectory: "public",
      installCommand: "",
      buildCommand: "",
      headers: [
        {
          source: "/v:version/(.*)",
          headers: [
            { key: "Access-Control-Allow-Origin", value: "*" },
            {
              key: "Cache-Control",
              value: "public, max-age=31536000, immutable",
            },
            { key: "X-Content-Type-Options", value: "nosniff" },
          ],
        },
      ],
    },
    null,
    2,
  ),
);
const code = readFileSync("dist/drive-sync.min.js");
console.log(
  code.length,
  "bytes. SRI = sha384-" + createHash("sha384").update(code).digest("base64"),
);
await build({
  ...options,
  format: "esm",
  entryPoints: ["src/react.ts"],
  external: ["react", "./index.js"],
  outfile: "dist/react.js",
});
