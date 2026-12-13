import * as z from "zod/mini";
import { canonical, safePath, MAX_SIZE } from "./archive.js";
const id = z.string().check(z.regex(/^[a-zA-Z0-9_-]+$/));
const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/));
const name = z.string().check(z.minLength(1));
export type BlobEntry = {
  cipherHash?: string;
  hash: string;
  fileId: string;
  sizeBytes: number;
};
export type BlobIndex = Record<string, BlobEntry>;
const blob = z.object({
  cipherHash: z.optional(digest),
  hash: digest,
  fileId: id,
  sizeBytes: z.int().check(z.nonnegative(), z.maximum(MAX_SIZE)),
});
export const BlobEntrySchema: Schema<BlobEntry> = blob;
const index = z
  .record(
    z.string().check(
      z.refine((path) => {
        try {
          return safePath(path) !== "__proto__";
        } catch {
          return false;
        }
      }),
    ),
    blob,
  )
  .check(z.refine((map) => Object.keys(map).length <= 9998));
const entry = z.object({
  cipherHash: z.optional(digest),
  fileId: id,
  fileName: name,
  rev: z.int().check(z.positive()),
  createdAt: z.iso.datetime(),
  deviceId: name,
  checksum: digest,
  sizeBytes: z.int().check(z.positive()),
  blobs: z.optional(index),
});
export interface SnapshotHistoryEntry {
  cipherHash?: string;
  fileId: string;
  fileName: string;
  rev: number;
  createdAt: string;
  deviceId: string;
  checksum: string;
  sizeBytes: number;
  blobs?: BlobIndex;
}
export interface DriveManifest {
  protocolVersion: "1.0" | "2.0";
  blobs?: BlobIndex;
  appName: string;
  rev: number;
  updatedAt: string;
  deviceId: string;
  latestSnapshotId: string | null;
  checksum: string | null;
  history: SnapshotHistoryEntry[];
}
export interface Schema<T> {
  parse(input: unknown): T;
}
export const SnapshotHistoryEntrySchema: Schema<SnapshotHistoryEntry> = entry;
export const DriveManifestSchema: Schema<DriveManifest> = z
  .object({
    protocolVersion: z.enum(["1.0", "2.0"]),
    blobs: z.optional(index),
    appName: name,
    rev: z.int().check(z.nonnegative()),
    updatedAt: z.iso.datetime(),
    deviceId: name,
    latestSnapshotId: z.nullable(id),
    checksum: z.nullable(digest),
    history: z.array(entry),
  })
  .check(
    z.refine((m) => {
      const [head] = m.history;
      if (
        m.protocolVersion === "1.0" &&
        (m.blobs || m.history.some((e) => e.blobs))
      )
        return false;
      if (
        m.protocolVersion === "2.0" &&
        (!m.blobs || canonical(m.blobs) !== canonical(head?.blobs ?? {}))
      )
        return false;
      if (!head)
        return (
          m.rev === 0 && m.latestSnapshotId === null && m.checksum === null
        );
      return (
        m.rev === head.rev &&
        head.fileId === m.latestSnapshotId &&
        head.checksum === m.checksum &&
        head.deviceId === m.deviceId &&
        head.createdAt === m.updatedAt &&
        new Set(m.history.map((e) => e.fileId)).size === m.history.length &&
        m.history.every((e, i) => i === 0 || e.rev < m.history[i - 1].rev)
      );
    }, "Inconsistent manifest history"),
  );

export interface SyncPayload<T> {
  data: T;
  files?: Record<string, Uint8Array>;
  /** Keys for IndexedDB stores without a keyPath. */
  keys?: Record<string, unknown[]>;
}
export interface StorageAdapter<T> {
  /** True only if every export hands ownership of fresh media buffers to the SDK. */
  transferFiles?: boolean;
  exportState(): Promise<SyncPayload<T>>;
  importState(payload: SyncPayload<T>): Promise<void>;
  getMeta?(key: string): Promise<string | null>;
  setMeta?(key: string, value: string): Promise<void>;
}
export type ConflictResolution =
  "use-local" | "use-remote" | "abort" | "download-both";
export type SyncStatus =
  | "idle"
  | "authenticating"
  | "checking"
  | "hashing"
  | "uploading"
  | "downloading"
  | "conflict"
  | "error";
export interface ConflictContext {
  writeError?: string;
  localRev: number;
  remoteManifest: DriveManifest;
  downloadBoth(): Promise<{ local: Blob; remote: Blob }>;
}
export interface DriveSyncConfig<T> {
  /** Require a local unlock before Drive access. */
  encryption?: "required";
  /** AES-256-GCM CryptoKey or the result of passphraseKey, passkeyKey or recoveryKey. */
  encryptionKey?: import("./encryption.js").BackupKey;
  /** Optional, server-backed Drive authorization. */
  session?: import("./backend.js").DriveSession;
  appName: string;
  clientId: string;
  adapter: StorageAdapter<T>;
  schema: Schema<T>;
  folderName?: string;
  /** An existing folder accessible to drive.file, for example selected via Google Picker. */
  folderId?: string;
  /** Expose explicit, optional Drive-wide OAuth prompts for shared folder access. */
  allowSharedDriveAccess?: boolean;
  /** Browser key restricted to the Google Picker API and authorized origins. */
  pickerApiKey?: string;
  /** Numeric project number. Defaults to the Google OAuth client ID prefix. */
  pickerAppId?: string;
  /** Return false while editing, studying or otherwise unable to accept a restore. */
  canAutoSync?: () => boolean;
  maxBackups?: number;
  deviceId?: string;
  useWorker?: boolean;
  deduplicateBlobs?: boolean;
  onConflict?: (
    context: ConflictContext,
  ) => ConflictResolution | Promise<ConflictResolution>;
  onStatusChange?: (status: SyncStatus) => void;
  onCleanupError?: (error: unknown, fileId: string) => void;
  /** For host apps that already manage Google access tokens. */
  getAccessToken?: () => Promise<string>;
}
