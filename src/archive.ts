import { zipSync, unzipSync, strToU8 } from "fflate";
import type { SyncPayload } from "./types.js";
export const MAX_SIZE = 256 * 1024 * 1024;
export function safePath(path: string) {
  if (
    typeof path !== "string" ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.split("/").some((p) => !p || p === "." || p === "..")
  )
    throw new Error("Unsafe snapshot path");
  return path;
}

// Reject values JSON would silently coerce or drop, particularly IndexedDB values.
export function canonical(value: unknown): string {
  const active = new Set<object>();
  function visit(v: unknown): unknown {
    if (
      v === null ||
      typeof v === "boolean" ||
      typeof v === "string" ||
      (typeof v === "number" && Number.isFinite(v))
    )
      return v;
    if (typeof v !== "object" || active.has(v))
      throw new Error("Expected acyclic JSON data");
    active.add(v);
    try {
      if (Array.isArray(v)) return Array.from(v, visit);
      if (
        Object.getPrototypeOf(v) !== Object.prototype &&
        Object.getPrototypeOf(v) !== null
      )
        throw new Error("Non-JSON object in snapshot");
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, visit((v as Record<string, unknown>)[k])]),
      );
    } finally {
      active.delete(v);
    }
  }
  return JSON.stringify(visit(value));
}
export async function sha256Hex(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function packSnapshot<T>({
  data,
  files = {},
  keys,
}: SyncPayload<T>): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    "data.json": strToU8(canonical(data)),
  };
  if (keys && Object.keys(keys).length)
    entries["keys.json"] = strToU8(canonical(keys));
  for (const path of Object.keys(files).sort()) {
    if (!(files[path] instanceof Uint8Array))
      throw new Error("Expected Uint8Array file");
    entries["files/" + safePath(path)] = files[path];
  }
  if (
    Object.keys(entries).length > 10000 ||
    Object.values(entries).reduce((n, f) => n + f.byteLength, 0) > MAX_SIZE
  )
    throw new Error("Snapshot exceeds limits");
  // ZIP writes local clock fields. A fixed wall time makes hashes independent of timezone.
  const bytes = zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1) });
  if (bytes.length > MAX_SIZE) throw new Error("ZIP exceeds size limit");
  return bytes;
}
export function unpackSnapshot<T = unknown>(bytes: Uint8Array): SyncPayload<T> {
  let size = 0;
  const seen = new Set<string>();
  if (bytes.length > MAX_SIZE) throw new Error("ZIP exceeds size limit");
  const entries = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      if (
        seen.has(name) ||
        seen.size >= 10000 ||
        (size += originalSize) > MAX_SIZE
      )
        throw new Error("Duplicate or oversized ZIP entries");
      seen.add(name);
      if (name !== "data.json" && name !== "keys.json") {
        if (!name.startsWith("files/")) throw new Error("Unexpected ZIP entry");
        safePath(name.slice(6));
      }
      return true;
    },
  });
  if (!entries["data.json"]) throw new Error("Missing data.json");
  const decode = (v: Uint8Array) =>
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(v));
  const files = Object.fromEntries(
    Object.entries(entries)
      .filter(([k]) => k.startsWith("files/"))
      .map(([k, v]) => [k.slice(6), v]),
  );
  const result: SyncPayload<T> = { data: decode(entries["data.json"]), files };
  if (entries["keys.json"]) result.keys = decode(entries["keys.json"]);
  return result;
}
export type Job =
  { pack: SyncPayload<unknown> } | { unpack: Uint8Array; checksum: string };
export async function processJob(job: Job) {
  if ("pack" in job) {
    const bytes = packSnapshot(job.pack);
    return { bytes, checksum: await sha256Hex(bytes) };
  }
  if ((await sha256Hex(job.unpack)) !== job.checksum)
    throw new Error("Snapshot checksum mismatch");
  return unpackSnapshot(job.unpack);
}
