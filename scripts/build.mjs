import { build } from "esbuild";
import {
  readFileSync,
  writeFileSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
} from "node:fs";
import { createHash } from "node:crypto";
const { version, driveSyncCDN } = JSON.parse(
  readFileSync("package.json", "utf8"),
);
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
const supabase = {
  ...options,
  entryPoints: ["src/supabase.ts"],
  banner: {
    js: "/*! Optional Supabase client | see THIRD_PARTY_LICENSES.txt */",
  },
};
await build({ ...supabase, format: "esm", outfile: "dist/supabase.js" });
await build({
  ...supabase,
  format: "iife",
  globalName: "DriveSyncSupabase",
  outfile: "dist/drive-sync-supabase.min.js",
});
const licenses = [
  "fflate",
  "zod",
  ...[
    "supabase-js",
    "functions-js",
    "auth-js",
    "postgrest-js",
    "storage-js",
    "realtime-js",
    "phoenix",
  ].map((n) => "@supabase/" + n),
  "iceberg-js",
  "tslib",
]
  .map((n) => {
    const dir = "node_modules/" + n;
    return (
      n +
      "\n" +
      readFileSync(
        dir + "/" + readdirSync(dir).find((f) => /^LICENSE(\.|$)/i.test(f)),
        "utf8",
      )
    );
  })
  .join("\n\n");
writeFileSync(
  "THIRD_PARTY_LICENSES.txt",
  licenses.replace(/\r\n/g, "\n").trimEnd() + "\n",
);
// Local previews must not be included in a later deployment by accident.
if (driveSyncCDN.version === version) {
  const dir = "cdn/public/v" + version;
  mkdirSync(dir, { recursive: true });
  for (const file of ["LICENSE", "THIRD_PARTY_LICENSES.txt"])
    copyFileSync(file, dir + "/" + file);
  copyFileSync("dist/drive-sync.min.js", dir + "/drive-sync.min.js");
  copyFileSync(
    "dist/drive-sync-supabase.min.js",
    dir + "/drive-sync-supabase.min.js",
  );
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
}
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
