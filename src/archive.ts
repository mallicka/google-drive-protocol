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
export function packSnapshot<T>(
  { data, files = {}, keys }: SyncPayload<T>,
  external?: Record<string, string>,
): Uint8Array {
  const entries: Record<string, Uint8Array> = {
    "data.json": strToU8(canonical(data)),
  };
  if (external && Object.keys(external).length)
    entries["media.json"] = strToU8(canonical(external));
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
export function unpackSnapshot<T = unknown>(
  bytes: Uint8Array,
  expected?: Record<string, string>,
): SyncPayload<T> {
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
      if (
        name !== "data.json" &&
        name !== "keys.json" &&
        name !== "media.json"
      ) {
        if (!name.startsWith("files/")) throw new Error("Unexpected ZIP entry");
        safePath(name.slice(6));
      }
      return true;
    },
  });
  if (!entries["data.json"]) throw new Error("Missing data.json");
  const decode = (v: Uint8Array) =>
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(v));
  const external = entries["media.json"];
  if (external || (expected && Object.keys(expected).length)) {
    if (
      !external ||
      !expected ||
      canonical(decode(external)) !== canonical(expected) ||
      [...seen].some((k) => k.startsWith("files/"))
    )
      throw new Error("Snapshot media index mismatch");
  }
  const files = Object.fromEntries(
    Object.entries(entries)
      .filter(([k]) => k.startsWith("files/"))
      .map(([k, v]) => [k.slice(6), v]),
  );
  const result: SyncPayload<T> = { data: decode(entries["data.json"]), files };
  if (entries["keys.json"]) result.keys = decode(entries["keys.json"]);
  return result;
}
type Files = Record<string, Uint8Array>;
export type Hashes = Record<string, string>;
export type Packed = {
  bytes: Uint8Array;
  checksum: string;
  files: Files;
  hashes: Hashes;
};
export type Job =
  | { pack: SyncPayload<unknown>; deduplicate?: boolean }
  | { unpack: Uint8Array; checksum: string; expected?: Hashes }
  | { hashFiles: Files }
  | { dataJson: string; inlineFiles?: Files }
  | { zipBytes: Uint8Array; zipChecksum?: string };
export async function hashFiles(files: Files) {
  const hashes: Hashes = Object.create(null);
  const paths = Object.keys(files).sort();
  if (Object.values(files).reduce((n, b) => n + b.length, 0) > MAX_SIZE * 4)
    throw new Error("Media exceeds 1 GiB");
  if (paths.length > 9998) throw new Error("Too many media files");
  for (const path of paths) {
    if (
      safePath(path) === "__proto__" ||
      !(files[path] instanceof Uint8Array) ||
      files[path].length > MAX_SIZE
    )
      throw new Error("Invalid media file");
    hashes[path] = await sha256Hex(files[path]);
  }
  return hashes;
}
export async function processJob(job: Job) {
  if ("hashFiles" in job) return hashFiles(job.hashFiles);
  if ("dataJson" in job) {
    const zipBytes = packSnapshot({
      data: JSON.parse(job.dataJson),
      files: job.inlineFiles,
    });
    return { zipBytes, zipChecksum: await sha256Hex(zipBytes) };
  }
  if ("zipBytes" in job) {
    if (job.zipChecksum && (await sha256Hex(job.zipBytes)) !== job.zipChecksum)
      throw Error("Snapshot checksum mismatch");
    const { data, files, keys } = unpackSnapshot(job.zipBytes);
    return { dataJson: canonical(data), files, keys };
  }
  if ("pack" in job) {
    const files = job.deduplicate ? (job.pack.files ?? {}) : {};
    const hashes = await hashFiles(files);
    const bytes = packSnapshot(
      job.deduplicate ? { ...job.pack, files: {} } : job.pack,
      hashes,
    );
    return { bytes, checksum: await sha256Hex(bytes), files, hashes };
  }
  if ((await sha256Hex(job.unpack)) !== job.checksum)
    throw new Error("Snapshot checksum mismatch");
  return unpackSnapshot(job.unpack, job.expected);
}
export function buffers(files: Files = {}) {
  return [
    ...new Set(
      Object.values(files)
        .map((v) => v.buffer)
        .filter((b): b is ArrayBuffer => b instanceof ArrayBuffer),
    ),
  ];
}
