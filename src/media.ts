import { MAX_SIZE, type Packed } from "./archive.js";
import { run } from "./jobs.js";
import type { DriveRestClient } from "./drive-client.js";
import type { BlobIndex, BlobEntry, SnapshotHistoryEntry } from "./types.js";

async function batches<T>(items: T[], fn: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 5) {
    const results = await Promise.allSettled(items.slice(i, i + 5).map(fn));
    for (const res of results) if (res.status === "rejected") throw res.reason;
  }
}

// Check Drive's current inventory once, including blobs left by interrupted pushes.
// Group before starting requests so even identical files in the same batch upload once.
export async function publishMedia(
  drive: DriveRestClient,
  parent: string,
  local: Packed,
): Promise<BlobIndex> {
  const paths = Object.keys(local.hashes);
  if (!paths.length) return {};
  const folderId = await drive.ensureSubfolder(parent, "blobs");
  const available = await drive.verifiedBlobs(folderId);
  const unique = new Map(paths.map((p) => [local.hashes[p], local.files[p]]));
  await batches([...unique], async ([hash, bytes]) => {
    if (available.get(hash)?.sizeBytes === bytes.length) return;
    const uploaded = await drive.uploadFile({
      folderId,
      fileName: hash,
      mimeType: "application/octet-stream",
      content: bytes,
      blobHash: hash,
    });
    if (uploaded.sha256Checksum && uploaded.sha256Checksum !== hash)
      throw new Error("Uploaded media checksum mismatch");
    available.set(hash, { hash, fileId: uploaded.id, sizeBytes: bytes.length });
  });
  return Object.fromEntries(
    paths.map((path) => [path, available.get(local.hashes[path])!]),
  );
}

export async function resolveMedia(
  drive: DriveRestClient,
  index: BlobIndex,
  local?: Packed,
  worker = true,
) {
  const cache = new Map<string, Uint8Array>();
  if (local)
    for (const [p, hash] of Object.entries(local.hashes))
      cache.set(hash, local.files[p]);
  const unique = new Map(Object.values(index).map((item) => [item.hash, item]));
  // Bound aggregate allocations even if a small index points to very large files.
  if (Object.values(index).reduce((n, b) => n + b.sizeBytes, 0) > MAX_SIZE * 4)
    throw new Error("Media exceeds 1 GiB");
  const missing = [...unique.values()].filter((b) => !cache.has(b.hash));
  for (let i = 0; i < missing.length; i += 5) {
    const batch = missing.slice(i, i + 5);
    const pending: Record<string, Uint8Array> = {};
    await batches(batch, async (b) => {
      const bytes = await drive.downloadBinary(b.fileId, b.sizeBytes);
      if (bytes.length !== b.sizeBytes)
        throw new Error("Media length mismatch");
      pending[b.hash] = bytes;
    });
    const verified = await run({ hashFiles: pending }, worker);
    for (const { hash } of batch) {
      if (verified[hash] !== hash) throw new Error("Media checksum mismatch");
      cache.set(hash, pending[hash]);
    }
  }
  return Object.fromEntries(
    Object.entries(index).map(([path, entry]) => {
      const bytes = cache.get(entry.hash)!;
      if (bytes.length !== entry.sizeBytes)
        throw new Error("Media length mismatch");
      return [path, bytes];
    }),
  );
}

export function orphanedMedia(
  retained: SnapshotHistoryEntry[],
  evicted: SnapshotHistoryEntry[],
) {
  const live = new Set(
    retained.flatMap((e) => Object.values(e.blobs ?? {}).map((v) => v.fileId)),
  );
  const orphaned = new Map<string, BlobEntry>();
  for (const e of evicted)
    for (const b of Object.values(e.blobs ?? {})) {
      if (!live.has(b.fileId)) orphaned.set(b.fileId, b);
    }
  return [...orphaned.values()];
}
