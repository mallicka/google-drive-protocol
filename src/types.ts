import * as z from "zod/mini";
const id = z.string().check(z.regex(/^[a-zA-Z0-9_-]+$/));
const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/));
const name = z.string().check(z.minLength(1));
const entry = z.object({
  fileId: id,
  fileName: name,
  rev: z.int().check(z.positive()),
  createdAt: z.iso.datetime(),
  deviceId: name,
  checksum: digest,
  sizeBytes: z.int().check(z.positive()),
});
export interface SnapshotHistoryEntry {
  fileId: string;
  fileName: string;
  rev: number;
  createdAt: string;
  deviceId: string;
  checksum: string;
  sizeBytes: number;
}
export interface DriveManifest {
  protocolVersion: "1.0";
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
    protocolVersion: z.literal("1.0"),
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
  | "uploading"
  | "downloading"
  | "conflict"
  | "error";
export interface ConflictContext {
  localRev: number;
  remoteManifest: DriveManifest;
  downloadBoth(): Promise<{ local: Blob; remote: Blob }>;
}
export interface DriveSyncConfig<T> {
  appName: string;
  clientId: string;
  adapter: StorageAdapter<T>;
  schema: Schema<T>;
  folderName?: string;
  /** An existing folder accessible to drive.file, for example selected via Google Picker. */
  folderId?: string;
  maxBackups?: number;
  deviceId?: string;
  useWorker?: boolean;
  onConflict?: (
    context: ConflictContext,
  ) => ConflictResolution | Promise<ConflictResolution>;
  onStatusChange?: (status: SyncStatus) => void;
  onCleanupError?: (error: unknown, fileId: string) => void;
  /** For host apps that already manage Google access tokens. */
  getAccessToken?: () => Promise<string>;
}
