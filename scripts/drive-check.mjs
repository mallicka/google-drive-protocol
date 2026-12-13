// Offline preflight. Takes public deployment information only.
import { parseArgs } from "node:util";
import { readFileSync, readdirSync, lstatSync } from "node:fs";
import { join, relative } from "node:path";

const usage =
  "node scripts/drive-check.mjs --origin https://app.example --mode browser|broker|supabase [--picker] [--callback-path /drive-callback.html] [--public-dir dist]";
function preflight() {
  const { values: args } = parseArgs({
    options: {
      origin: { type: "string" },
      mode: { type: "string", default: "browser" },
      picker: { type: "boolean" },
      "public-dir": { type: "string" },
      "callback-path": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (args.help) return console.log(usage);
  const mode = args.mode;
  if (!["browser", "broker", "supabase"].includes(mode))
    throw Error("Unknown auth mode.");
  let url;
  try {
    url = new URL(args.origin);
  } catch {
    throw Error("Specify an exact app origin.");
  }
  if (
    url.origin !== args.origin ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname))
    )
  )
    throw Error(
      "Use the exact HTTPS origin or HTTP localhost including port. Remove paths and trailing slash.",
    );
  const origin = url.origin;
  const path = args["callback-path"] ?? "/drive-auth/callback";
  if (
    (mode !== "supabase" && args["callback-path"] !== undefined) ||
    !/^\/[a-zA-Z0-9_./-]+$/.test(path) ||
    path.includes("//") ||
    new URL(path, origin).pathname !== path
  )
    throw Error(
      "A custom callback path must be a plain same-origin path in Supabase mode.",
    );
  console.log("Google Web client — authorized JavaScript origin", origin);
  console.log("Enable Drive API. Begin with drive.file.");
  if (args.picker)
    console.log(
      "Enable Picker API. Restrict browser key referrers to",
      origin + "/*",
      "and https://docs.google.com/*",
    );
  if (mode === "browser")
    console.log("Browser popup flow. No Drive broker redirect URI.");
  else {
    console.log("Google authorized redirect URI", origin + path);
    console.log("DRIVE_ORIGIN=" + origin);
    if (mode === "broker")
      console.log(
        "Proxy POST /drive-auth and GET /drive-auth/callback to the loopback broker.",
      );
    else
      console.log(
        "DRIVE_REDIRECT_URI=" +
          origin +
          path +
          "\nHost the callback on the app origin. Verify the Edge Function and migration.",
      );
  }
  const root = args["public-dir"];
  if (!root) return;
  if (!lstatSync(root).isDirectory())
    throw Error("Expected a public directory.");
  let count = 0,
    failed = false;
  function warn(file, reason) {
    console.error("CHECK", relative(root, file), reason);
    failed = true;
  }
  function inspect(dir) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const name = item.name;
      const file = join(dir, name);
      if (item.isSymbolicLink()) {
        warn(file, "Symlink was not scanned.");
        continue;
      }
      if (
        /^(?:\.env(?:\..*)?|\.git|node_modules|.*\.sqlite(?:3)?(?:-.*)?|.*\.(?:pem|key|tgz))$/i.test(
          name,
        )
      ) {
        warn(file, "Private or non-public file in the deployment.");
        continue;
      }
      if (item.isDirectory()) {
        inspect(file);
        continue;
      }
      if (
        !item.isFile() ||
        !/\.(?:html?|[cm]?js|map|json|txt|css)$/i.test(name)
      )
        continue;
      count++;
      const body = readFileSync(file, "utf8");
      if (
        /GOCSPX-[\w-]{12,}|sb_secret_[\w-]{12,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----|(?:GOOGLE_CLIENT_SECRET|DRIVE_KEY|SUPABASE_SERVICE_ROLE_KEY)["']?\s*[:=]\s*["']?[\w.-]{16,}/.test(
          body,
        ) ||
        [...body.matchAll(/\beyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g)].some(
          ([, p]) => {
            try {
              return (
                JSON.parse(Buffer.from(p, "base64url").toString()).role ===
                "service_role"
              );
            } catch {
              return false;
            }
          },
        )
      )
        warn(
          file,
          "Possible server credential. Review privately before deploying.",
        );
      if (/\bDSR1(?:[\s-]*[a-f0-9]){72}\b/i.test(body))
        warn(
          file,
          "Possible backup recovery code. Remove it from public assets and review exposure.",
        );
      if (!/\.html?$/i.test(name)) continue;
      for (const [tag] of body.matchAll(/<script\b[^>]*>/gi)) {
        const src = tag.match(
          /\bsrc\s*=\s*["']https:\/\/drive-sync-protocol\.vercel\.app\/v([^/]+)\/(drive-sync(?:-supabase)?\.min\.js)["']/i,
        );
        if (!src) continue;
        const { driveSyncCDN } = JSON.parse(
          readFileSync(new URL("../package.json", import.meta.url), "utf8"),
        );
        const sri = driveSyncCDN.integrity[src[2]];
        const version = driveSyncCDN.version;
        if (
          version === "0.6.0" &&
          /<drive-sync-encrypted\b|<drive-sync\b[^>]*\bencryption\s*=/i.test(
            body,
          )
        )
          warn(
            file,
            "The published SDK cannot encrypt backups. Self-host the encryption preview.",
          );
        if (
          src[1] !== version ||
          !tag
            .match(/\bintegrity\s*=\s*["']([^"']+)["']/i)?.[1]
            .split(/\s+/)
            .includes(sri) ||
          !/\bcrossorigin\s*=\s*["']anonymous["']/i.test(tag)
        )
          warn(
            file,
            "CDN tag differs from the published version, integrity hash or anonymous CORS setting.",
          );
      }
    }
  }
  inspect(root);
  if (!count) throw Error("No supported public text assets found.");
  console.log("Public text assets inspected", count);
  if (failed) process.exitCode = 1;
  else
    console.log(
      "No issues detected by offline checks. Verify live routes and consent separately.",
    );
}
try {
  preflight();
} catch (e) {
  console.error(
    e.code
      ? "Check the command options, directory and skill files."
      : e.message,
  );
  console.error(usage);
  process.exitCode = 1;
}
