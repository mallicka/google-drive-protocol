import type { FolderCipher } from "./encryption.js";
import { MAX_SIZE, sha256Hex, type Packed } from "./archive.js";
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
  cipher?: FolderCipher,
  history: SnapshotHistoryEntry[] = [],
): Promise<BlobIndex> {
  const paths = Object.keys(local.hashes);
  if (!paths.length) return {};
  const folderId = await drive.ensureSubfolder(parent, "blobs");
  const available = await drive.verifiedBlobs(folderId);
  const logical = new Map<string, BlobEntry>();
  if (cipher) {
    // Reuse only authenticated history entries whose ciphertext still matches Drive.
    for (const entry of history)
      for (const blob of Object.values(entry.blobs ?? {})) {
        const stored = available.get(blob.cipherHash!);
        if (
          stored &&
          stored.fileId === blob.fileId &&
          stored.sizeBytes === blob.sizeBytes + 28
        )
          logical.set(blob.hash, blob);
      }
  }
  const unique = new Map(paths.map((p) => [local.hashes[p], local.files[p]]));
  await batches([...unique], async ([hash, bytes]) => {
    const reusable = cipher ? logical : available;
    if (reusable.get(hash)?.sizeBytes === bytes.length) return;
    const content = cipher ? await cipher.seal("media:" + hash, bytes) : bytes;
    if (content.length > MAX_SIZE)
      throw Error("Encrypted media exceeds 256 MiB");
    const digest = cipher ? await sha256Hex(content) : hash;
    const uploaded = await drive.uploadFile({
      folderId,
      fileName: digest,
      mimeType: "application/octet-stream",
      content,
      blobHash: digest,
    });
    if (uploaded.sha256Checksum && uploaded.sha256Checksum !== digest)
      throw new Error("Uploaded media checksum mismatch");
    reusable.set(hash, {
      hash,
      ...(cipher ? { cipherHash: digest } : {}),
      fileId: uploaded.id,
      sizeBytes: bytes.length,
    });
  });
  return Object.fromEntries(
    paths.map((path) => [
      path,
      (cipher ? logical : available).get(local.hashes[path])!,
    ]),
  );
}

export async function resolveMedia(
  drive: DriveRestClient,
  index: BlobIndex,
  local?: Packed,
  worker = true,
  cipher?: FolderCipher,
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
      const stored = await drive.downloadBinary(
        b.fileId,
        b.sizeBytes + (cipher ? 28 : 0),
      );
      if (cipher && (await sha256Hex(stored)) !== b.cipherHash)
        throw Error("Encrypted media checksum mismatch");
      const bytes = cipher
        ? await cipher.open("media:" + b.hash, stored)
        : stored;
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
