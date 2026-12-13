import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
const files = {
  "/": "examples/index.html",
  "/dist/drive-sync.min.js": "dist/drive-sync.min.js",
  "/live": "tests/live.html",
  "/test": "tests/browser.html",
  "/cdn": "examples/index.html",
  "/test-cdn": "tests/browser.html",
};
createServer(async (req, res) => {
  if (req.headers.host !== "localhost:5173") {
    res.writeHead(403).end();
    return;
  }
  if (
    req.url === "/live-status" &&
    req.method === "POST" &&
    req.headers.origin === "http://localhost:5173"
  ) {
    let status = "";
    for await (const chunk of req) {
      status += chunk;
      if (status.length > 32) {
        res.writeHead(400).end();
        return;
      }
    }
    if (/^(fail-)?(init|auth|folder|backup|update|restore|pass)$/.test(status))
      console.log("Live check", status);
    res.writeHead(204).end();
    return;
  }
  const file = Object.hasOwn(files, req.url) && files[req.url];
  if (!file) {
    res.writeHead(404).end();
    return;
  }
  try {
    let body = await readFile(file);
    // The standalone example pins the release. Test current sources on the root route.
    const script = /<script\s+src="[^"]*drive-sync\.min\.js"[^>]*><\/script>/;
    if (req.url === "/")
      body = body
        .toString()
        .replace(script, '<script src="/dist/drive-sync.min.js"></script>');
    if (req.url === "/test-cdn" || req.url === "/live") {
      const demo = await readFile("examples/index.html", "utf8");
      body = body.toString().replace(script, demo.match(script)[0]);
    }
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (
      clientId &&
      /^[a-zA-Z0-9.-]+\.apps\.googleusercontent\.com$/.test(clientId) &&
      file.endsWith(".html")
    ) {
      body = body
        .toString()
        .replace('id="client"', 'id="client" value="' + clientId + '"');
    }
    res.writeHead(200, {
      "Content-Type": file.endsWith(".js")
        ? "text/javascript"
        : "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
}).listen(5173, "localhost", () => console.log("http://localhost:5173"));
